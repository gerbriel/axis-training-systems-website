-- ============================================================
-- Axis Training Systems, 054: what the review of 051-053 found
-- ============================================================
--
-- Two read-only reviews ran against 051, 052 and 053 on a throwaway database
-- (one on the SQL, one on the edge functions that call it). Everything here is
-- a fix they asked for. Every statement is `create or replace` or guarded, so
-- the file is re-runnable, and no function changes its signature, so grants
-- carry over.
--
--   1. An account admitted through an invitation could not be deleted. This is
--      older than 052 but 052 leaned on it: client-create's rollback had to
--      DELETE its own invitation to get the auth user deleted.
--   2. Two "Add client" submits for one address at once could strand an active
--      client with no coach. The address lock in staff_add_client_prepare is
--      transaction-scoped, so it did not cover the createUser step between
--      prepare and finish.
--   3. staff_add_client_finish bound its assignment to "an invitation by this
--      coach, accepted by this account", which a coach's ordinary invitation
--      from months ago also satisfies. It now binds to the bridging invitation
--      specifically.
--   4. issue_client_access_link told an unassigned coach whether an athlete id
--      was pending or suspended before deciding they may not ask.
--   5. client_access_preview echoed the email the link was issued to, which
--      can drift from the account's current address.
--   6. billing_directory() handed every profile, pending applicants included,
--      to anyone holding view_billing.
--   7. A billing plan could be moved to another client with payments under it;
--      a payment with no plan accepted a staff account as the client; a
--      payment against a paused or cancelled plan still advanced its due date;
--      billing_shift_date depended on the session time zone while declared
--      immutable.
-- ============================================================


-- ── 1. An accepted invitation survives the deletion of its account ─────────
--
-- `invitations.accepted_by` is `on delete set null` (012). The referential
-- UPDATE that fires when the account is deleted was refused by two things:
-- the `invitations_accepted_pair` check, which insisted accepted_at and
-- accepted_by are null together, and `invitations_before_update`, which froze
-- accepted_by. So `auth.admin.deleteUser` and the dashboard's delete both
-- failed for every invited athlete and coach.
--
-- The record stays a record: accepted_at is kept, and accepted_by may go to
-- null ONLY once the profile it pointed at is gone. Nulling it while the
-- profile exists is still refused, and so is re-pointing it. The RI action
-- runs as the table owner, so the profiles lookup is not subject to RLS.
-- claim_invitation_token already answers `already_used` for an accepted row
-- whose accepted_by is null.

alter table public.invitations drop constraint if exists invitations_accepted_pair;
alter table public.invitations add constraint invitations_accepted_pair
  check (accepted_by is null or accepted_at is not null);

create or replace function public.invitations_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.email      is distinct from old.email
     or new.role       is distinct from old.role
     or new.coach_slug is distinct from old.coach_slug
     or new.invited_by is distinct from old.invited_by
     or new.token_hash is distinct from old.token_hash
     or new.expires_at is distinct from old.expires_at
     or new.created_at is distinct from old.created_at
     or new.first_name is distinct from old.first_name
     or new.last_name  is distinct from old.last_name
     or new.note       is distinct from old.note then
    raise exception 'An invitation cannot be edited. Revoke it and send a new one'
      using errcode = '22023';
  end if;

  if old.accepted_at is not null
     and (new.accepted_at is distinct from old.accepted_at
          or (new.accepted_by is distinct from old.accepted_by
              and not (new.accepted_by is null
                       and not exists (select 1 from public.profiles p where p.id = old.accepted_by)))
          or new.revoked_at is distinct from old.revoked_at) then
    raise exception 'An accepted invitation is a record of what happened and cannot change'
      using errcode = '22023';
  end if;

  if old.revoked_at is not null and new.revoked_at is null then
    raise exception 'A revoked invitation cannot be reinstated' using errcode = '22023';
  end if;

  if new.accepted_at is not null and new.revoked_at is not null then
    raise exception 'A revoked invitation cannot be accepted' using errcode = '22023';
  end if;

  return new;
end $$;


-- ── 2. One "Add client" at a time per address ───────────────────────────────
--
-- The bridging invitation IS the in-progress marker: it is live for an hour,
-- carries note 'Added by staff', and belongs to the actor. A second prepare
-- for the same address while one exists answers `in_progress` instead of
-- superseding it (which is what let the first request's finish fail and its
-- rollback misfire). Same body as 052 otherwise.
--
-- A coach's own ORDINARY invitation for the address (sent earlier through
-- invite-send) is still superseded by the bridging one, as before: the client
-- becomes an account now, and the old emailed link reads as used. Send invite
-- from the roster gives them a fresh way in.

create or replace function public.staff_add_client_prepare(
  p_actor      uuid,
  p_email      text,
  p_first_name text,
  p_last_name  text,
  p_coach      uuid,
  p_token_hash text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_email   text := lower(btrim(coalesce(p_email, '')));
  v_refusal text;
  v_status  public.profile_status;
  v_live    record;
  v_today   int;
  v_id      bigint;
begin
  v_refusal := public.staff_add_client_refusal(p_actor, p_coach);
  if v_refusal is not null then
    return jsonb_build_object('ok', false, 'code', v_refusal);
  end if;

  if v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' or length(v_email) > 254 then
    return jsonb_build_object('ok', false, 'code', 'invalid_email');
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('staff_add_client:' || v_email));

  select count(*) into v_today
    from public.staff_added_clients
   where added_by = p_actor and created_at > now() - interval '1 day';
  if v_today >= 50 then
    return jsonb_build_object('ok', false, 'code', 'cap_reached');
  end if;

  select status into v_status from public.profiles where lower(email) = v_email limit 1;
  if v_status is not null then
    return jsonb_build_object('ok', false, 'code',
      case v_status when 'pending' then 'exists_pending' else 'exists' end);
  end if;

  if exists (select 1 from public.coach_routing r where lower(r.email) = v_email) then
    return jsonb_build_object('ok', false, 'code', 'staff_address');
  end if;

  -- A bridging invitation already live for this address: another request is
  -- between prepare and finish right now (or failed seconds ago and its
  -- revoke has not landed). Refuse rather than supersede it.
  if exists (
    select 1 from public.invitations i
     where i.email = v_email and i.note = 'Added by staff'
       and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()
  ) then
    return jsonb_build_object('ok', false, 'code', 'in_progress');
  end if;

  select i.role, i.invited_by into v_live
    from public.invitations i
   where i.email = v_email and i.accepted_at is null and i.revoked_at is null
     and i.expires_at > now()
   limit 1;
  if found and (v_live.role <> 'athlete' or v_live.invited_by <> p_actor) then
    return jsonb_build_object('ok', false, 'code', 'invited_elsewhere');
  end if;

  insert into public.invitations (
    email, first_name, last_name, note, role, coach_slug, invited_by, token_hash, expires_at
  ) values (
    v_email,
    nullif(left(btrim(coalesce(p_first_name, '')), 80), ''),
    nullif(left(btrim(coalesce(p_last_name, '')), 80), ''),
    'Added by staff',
    'athlete',
    null,
    p_actor,
    p_token_hash,
    now() + interval '1 hour'
  )
  returning id into v_id;

  return jsonb_build_object('ok', true, 'invitation_id', v_id);
exception
  when sqlstate '22023' then
    return jsonb_build_object('ok', false, 'code', 'refused', 'message', left(sqlerrm, 300));
end $$;


-- ── 3. finish binds to the bridging invitation, not any invitation ──────────

create or replace function public.staff_add_client_finish(
  p_actor         uuid,
  p_invitation_id bigint,
  p_athlete       uuid,
  p_coach         uuid,
  p_phone         text,
  p_note          text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_refusal text;
  v_ok      boolean;
  v_phone   text := nullif(left(btrim(coalesce(p_phone, '')), 32), '');
begin
  v_refusal := public.staff_add_client_refusal(p_actor, p_coach);
  if v_refusal is not null then
    return jsonb_build_object('ok', false, 'code', v_refusal);
  end if;

  -- The invitation prepare just wrote: this actor's, 'Added by staff', minted
  -- within its one-hour life, and accepted by the account just created. An
  -- older ordinary invitation by the same coach no longer qualifies.
  select exists (
    select 1 from public.invitations i
     where i.id = p_invitation_id
       and i.invited_by = p_actor
       and i.accepted_by = p_athlete
       and i.role = 'athlete'
       and i.note = 'Added by staff'
       and i.created_at > now() - interval '1 hour'
  ) into v_ok;
  if not v_ok then
    return jsonb_build_object('ok', false, 'code', 'not_admitted');
  end if;

  if not exists (
    select 1 from public.profiles p
     where p.id = p_athlete and p.role = 'athlete' and p.status = 'active'
  ) then
    return jsonb_build_object('ok', false, 'code', 'not_admitted');
  end if;

  if exists (select 1 from public.staff_added_clients where athlete_id = p_athlete) then
    return jsonb_build_object('ok', false, 'code', 'already_finished');
  end if;

  insert into public.athlete_coaches (athlete_id, coach_id, assigned_by)
  values (p_athlete, p_coach, p_actor)
  on conflict do nothing;

  if v_phone is not null then
    update public.profiles set phone = v_phone where id = p_athlete;
  end if;

  insert into public.staff_added_clients (athlete_id, added_by, coach_id, note)
  values (p_athlete, p_actor, p_coach, nullif(left(btrim(coalesce(p_note, '')), 500), ''));

  return jsonb_build_object('ok', true);
end $$;


-- ── 4. abort no longer deletes anything ─────────────────────────────────────
--
-- With section 1 in place the auth user can be deleted while its accepted
-- invitation stays on record (accepted_by goes null). So abort only revokes a
-- bridging invitation that was never accepted; an accepted one is history.

create or replace function public.staff_add_client_abort(p_actor uuid, p_invitation_id bigint)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  update public.invitations
     set revoked_at = now(), revoked_by = p_actor
   where id = p_invitation_id and invited_by = p_actor
     and note = 'Added by staff'
     and accepted_at is null and revoked_at is null;
end $$;


-- ── 5. Send invite: decide who may ask before saying anything ───────────────
--
-- The actor check stays first (it says nothing about the target). Then the
-- permission check, so an unassigned coach gets `not_found` for every athlete
-- they may not see, pending and suspended included. Only a caller who may
-- act on the athlete learns the reason a link cannot be issued.

create or replace function public.issue_client_access_link(
  p_actor      uuid,
  p_athlete    uuid,
  p_token_hash text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_actor   public.profiles%rowtype;
  v_target  public.profiles%rowtype;
  v_allowed boolean;
  v_id      bigint;
  v_exp     timestamptz := now() + interval '14 days';
begin
  select * into v_actor from public.profiles where id = p_actor;
  if v_actor.id is null or v_actor.status <> 'active' or v_actor.role = 'athlete' then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;

  v_allowed := v_actor.role = 'admin'
    or public.profile_has_permission(p_actor, 'manage_staff')
    or exists (select 1 from public.athlete_coaches ac
                where ac.athlete_id = p_athlete and ac.coach_id = p_actor);
  if not v_allowed then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;

  select * into v_target from public.profiles where id = p_athlete;
  if v_target.id is null or v_target.role <> 'athlete' then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if v_target.status = 'pending' then
    return jsonb_build_object('ok', false, 'code', 'pending');
  end if;
  if v_target.status <> 'active' then
    return jsonb_build_object('ok', false, 'code', 'suspended');
  end if;

  update public.client_access_links
     set revoked_at = now()
   where athlete_id = p_athlete and revoked_at is null;

  insert into public.client_access_links (athlete_id, email, token_hash, created_by, expires_at)
  values (p_athlete, lower(v_target.email), p_token_hash, p_actor, v_exp)
  returning id into v_id;

  return jsonb_build_object(
    'ok', true,
    'id', v_id,
    'email', lower(v_target.email),
    'first_name', v_target.first_name,
    'inviter_name', nullif(btrim(coalesce(v_actor.display_name,
                      concat_ws(' ', v_actor.first_name, v_actor.last_name))), ''),
    'created_at', now(),
    'expires_at', v_exp
  );
end $$;


-- ── 6. The welcome page shows the account's current address ─────────────────
--
-- The link row keeps the address it was issued to as a record; the page reads
-- the live one, so a client who changed their email between the invite and
-- opening it is told the address that will actually sign them in.

create or replace function public.client_access_preview(p_token text)
returns table (
  email        text,
  first_name   text,
  inviter_name text,
  expires_at   timestamptz,
  status       text
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    lower(t.email),
    t.first_name,
    nullif(btrim(coalesce(a.display_name, concat_ws(' ', a.first_name, a.last_name))), ''),
    l.expires_at,
    case
      when l.revoked_at is not null then 'revoked'
      when t.status <> 'active'     then 'revoked'
      when l.expires_at <= now()    then 'expired'
      else 'pending'
    end
  from public.client_access_links l
  join public.profiles t on t.id = l.athlete_id
  left join public.profiles a on a.id = l.created_by
  where length(coalesce(p_token, '')) between 16 and 400
    and l.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
$$;


-- ── 7. The billing directory is clients and staff, not everyone ─────────────
--
-- Pending applicants are not clients and have no business in a billing
-- picker. Athletes appear when active, or when they already hold a plan (an
-- ended client's history must stay reachable). Staff appear unless pending.

create or replace function public.billing_directory()
returns table (
  id        uuid,
  role      public.user_role,
  status    public.profile_status,
  name      text,
  email     text,
  coach_ids uuid[]
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (public.is_axis_admin()
          or public.has_permission('view_billing')
          or public.has_permission('manage_billing')) then
    raise exception 'You do not have access to client billing.' using errcode = '42501';
  end if;

  return query
    select p.id, p.role, p.status,
           coalesce(nullif(btrim(p.display_name), ''),
                    nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), ''),
                    p.email) as name,
           p.email,
           coalesce((select array_agg(ac.coach_id order by ac.assigned_at)
                       from public.athlete_coaches ac
                      where ac.athlete_id = p.id), '{}'::uuid[]) as coach_ids
      from public.profiles p
     where p.status <> 'pending'
       and (p.role <> 'athlete'
            or p.status = 'active'
            or exists (select 1 from public.client_billing_plans b where b.client_id = p.id))
     order by 4;
end $$;


-- ── 8. Billing guards ───────────────────────────────────────────────────────

-- 8a. A plan with payments stays with its client. Moving it would leave the
--     payments disagreeing with the plan about whose money it was.
create or replace function public.client_billing_plans_prepare()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role public.user_role;
  v_dim  int;
  v_day  int;
begin
  new.updated_at := now();

  if tg_op = 'INSERT' then
    if auth.uid() is not null then new.created_by := auth.uid(); end if;
    if new.next_due_date is null and new.status = 'active' then
      new.next_due_date := new.start_date;
    end if;
    new.anchor_day := extract(day from coalesce(new.next_due_date, new.start_date))::smallint;
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
    new.anchor_day := coalesce(old.anchor_day,
                               extract(day from coalesce(new.next_due_date, new.start_date))::smallint);
    if new.next_due_date is not null
       and new.next_due_date is distinct from old.next_due_date then
      v_day := extract(day from new.next_due_date)::int;
      v_dim := extract(day from (date_trunc('month', new.next_due_date::timestamp)
                                 + interval '1 month - 1 day'))::int;
      if v_day <> least(new.anchor_day::int, v_dim) then
        new.anchor_day := v_day::smallint;
      end if;
    end if;

    if new.client_id is distinct from old.client_id
       and exists (select 1 from public.client_payments p where p.plan_id = old.id) then
      raise exception 'A plan with payments cannot be moved to another client.'
        using errcode = '22023';
    end if;
  end if;

  if tg_op = 'INSERT' or new.client_id is distinct from old.client_id then
    select p.role into v_role from public.profiles p where p.id = new.client_id;
    if v_role is null then
      raise exception 'That client account does not exist.' using errcode = '22023';
    end if;
    if v_role <> 'athlete' then
      raise exception 'Billing plans are for client accounts. That person is staff.'
        using errcode = '22023';
    end if;
  end if;

  if new.coach_id is not null
     and (tg_op = 'INSERT' or new.coach_id is distinct from old.coach_id) then
    select p.role into v_role from public.profiles p where p.id = new.coach_id;
    if v_role is null or v_role not in ('coach', 'admin') then
      raise exception 'The coach on a plan must be a coach or admin account.'
        using errcode = '22023';
    end if;
  end if;

  return new;
end $$;

-- 8b. A payment's client is a client even when it is not against a plan, and
--     only an ACTIVE recurring plan moves forward when paid. A payment against
--     a paused or cancelled plan is recorded and moves nothing, so the delete
--     path (which only undoes a recorded advance) stays symmetric.
create or replace function public.client_payments_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_plan public.client_billing_plans%rowtype;
  v_role public.user_role;
begin
  if auth.uid() is not null
     and not (public.is_axis_admin() or public.has_permission('manage_billing')) then
    raise exception 'You can see billing but not record payments.' using errcode = '42501';
  end if;

  new.advanced_from := null;
  new.advanced_to   := null;
  new.ended_plan    := false;
  new.created_at    := now();
  if auth.uid() is not null then new.recorded_by := auth.uid(); end if;

  if new.plan_id is null then
    select p.role into v_role from public.profiles p where p.id = new.client_id;
    if v_role is null then
      raise exception 'That client account does not exist.' using errcode = '22023';
    end if;
    if v_role <> 'athlete' then
      raise exception 'Payments are recorded against client accounts. That person is staff.'
        using errcode = '22023';
    end if;
    return new;
  end if;

  select * into v_plan from public.client_billing_plans
   where id = new.plan_id for update;

  if not found then
    raise exception 'That plan does not exist.' using errcode = '22023';
  end if;
  if new.client_id is null then
    new.client_id := v_plan.client_id;
  elsif new.client_id <> v_plan.client_id then
    raise exception 'That plan belongs to a different client.' using errcode = '22023';
  end if;

  if v_plan.billing_cycle = 'one_time' then
    if v_plan.status in ('active', 'paused') then
      update public.client_billing_plans set status = 'ended' where id = v_plan.id;
      new.ended_plan := true;
    end if;
  elsif v_plan.next_due_date is not null and v_plan.status = 'active' then
    new.advanced_from := v_plan.next_due_date;
    new.advanced_to   := public.billing_shift_date(
      v_plan.next_due_date, v_plan.billing_cycle, v_plan.anchor_day, 1);
    update public.client_billing_plans
       set next_due_date = new.advanced_to
     where id = v_plan.id;
  end if;

  return new;
end $$;

-- 8c. Immutable means immutable. `date_trunc('month', date)` picks the
--     timestamptz overload and so reads the session TimeZone; on a timestamp
--     without zone it is pure arithmetic. Same answers, now by construction.
create or replace function public.billing_shift_date(
  p_date   date,
  p_cycle  public.billing_cycle,
  p_anchor smallint,
  p_steps  int default 1
)
returns date
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_months int;
  v_first  date;
  v_dim    int;
  v_anchor int := coalesce(p_anchor, extract(day from p_date)::int);
begin
  if p_date is null then return null; end if;

  if p_cycle = 'weekly'   then return p_date + 7  * p_steps; end if;
  if p_cycle = 'biweekly' then return p_date + 14 * p_steps; end if;
  if p_cycle = 'one_time' then return p_date; end if;

  v_months := p_steps * case p_cycle
                          when 'monthly'   then 1
                          when 'quarterly' then 3
                          when 'yearly'    then 12
                        end;
  v_first := (date_trunc('month', p_date::timestamp) + make_interval(months => v_months))::date;
  v_dim   := extract(day from (v_first::timestamp + interval '1 month - 1 day'))::int;
  return v_first + (least(v_anchor, v_dim) - 1);
end $$;


-- ── 9. The time clock is retired from the permission catalogue ──────────────
--
-- The feature left the UI today (no panel, no widget, no coach-hours report,
-- no catalogue entry in src/lib/userManagement.ts). The row stayed in
-- `permissions`, so an existing grant of it was invisible and unrevokable from
-- the editor. Dropping the row cascades to role_permissions and
-- staff_permissions (016). The `time_entries` table and `report_coach_hours`
-- stay until the owner decides what happens to the logged hours.

delete from public.permissions where key = 'view_timeclock_all';


-- ── 10. Verify ───────────────────────────────────────────────────────────────
--
--   -- 1. Delete an invited account: succeeds, the invitation keeps accepted_at.
--   delete from auth.users where email = '<invited address>';
--   select accepted_at, accepted_by from public.invitations where email = '<invited address>';
--
--   -- 2. Two prepares for one address: the second answers in_progress.
--   -- 5. As an unassigned coach, issue_client_access_link on a pending athlete: not_found.
--   -- 7. billing_directory() as admin: no status = 'pending' rows.
--   -- 8. Payment on a cancelled plan: recorded, next_due_date unchanged.
