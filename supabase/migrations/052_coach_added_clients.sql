-- ============================================================
-- Axis Training Systems, 052: a coach adds a client without inviting them
-- ============================================================
--
-- A coach (or an admin) types a client's name and email and the client exists
-- right away: an ACTIVE athlete profile, assigned to that coach in
-- `athlete_coaches`, so training blocks, forms, threads, notes and billing all
-- have a `profiles.id` to hang off. Nothing is emailed. Later, from the roster,
-- staff press "Send invite" and get a link (emailed too when Resend is set up).
--
-- Every athlete-linked table FKs `profiles`, which FKs `auth.users`, so "add
-- without inviting" means creating the auth user server-side. The edge function
-- `client-create` does that with the admin API. This file holds everything the
-- database has to decide, and the one rule that matters most:
--
--   THE ACCOUNT IS ADMITTED BY THE EXISTING GATE, NOT BY A NEW BYPASS.
--
-- `client-create` first writes an ordinary athlete invitation attributed to the
-- caller (`staff_add_client_prepare`). `invitations_before_insert` (012) checks
-- that the caller may invite an athlete exactly as it does for invite-send. Then
-- the auth user is created with `email_confirm: true`, `handle_new_user` (017)
-- sees a confirmed address, `admit_confirmed_user` finds the invitation, and the
-- profile becomes an active athlete. No `privileged_write` ticket is taken in
-- this file; the only privileged write is the one 017 already performs.
--
-- WHY email_confirm IS SAFE HERE. The F8 rule in 017 is "an address nobody has
-- proven belongs to nobody". Marking this address confirmed does not hand it to
-- anyone: the account has no password and no identity anybody else holds, so
-- the only ways into it are a magic link or password reset (both mailed to the
-- address) or Google with that same address (Google vouches for it, and
-- Supabase links the Google identity only to a confirmed user). The person who
-- typed the email gets no credential at all. docs/AUTH.md walks each provider.
--
-- THE ASSIGNMENT, AND 033. Since 033 an `athlete_coaches` write needs admin or
-- `manage_staff`, because a coach who could write that table could attach
-- themselves to ANY athlete and then message them. `staff_add_client_finish`
-- inserts the row with the service role, after its own check, and the check is
-- narrower than 033's hole: it only ever assigns the athlete whose account was
-- created in this same request, proven by the invitation having been accepted
-- BY that new account and issued BY the caller. A coach cannot name an existing
-- athlete here, and can only name themselves as the coach. An admin may name
-- any active coach or admin.
--
-- "SEND INVITE" IS A SECOND TOKEN TABLE, NOT AN INVITATION. invitations are
-- refused for addresses that already have an account (012), and that refusal
-- is right for them. `client_access_links` carries the same token design for a
-- client who already exists: 32 random bytes minted in the edge function, only
-- the SHA-256 stored here, one live link per client, a new link revokes the old
-- one in the same statement. The link is NOT a credential. It opens a page that
-- says who added you and offers Google, an email link, or a password reset.
--
-- Requires 011, 012, 016, 017 and 023/033.
--
-- Re-runnable.
-- ============================================================


-- ── 1. Who was added by staff ───────────────────────────────────────────────
--
-- One row per client created by `client-create`. It is the record behind the
-- "Not invited yet" badge, and the count behind the daily cap below. Clients
-- read nothing here; staff read it through `client_access_status`.

create table if not exists public.staff_added_clients (
  athlete_id uuid primary key references public.profiles (id) on delete cascade,
  added_by   uuid references public.profiles (id) on delete set null,
  coach_id   uuid references public.profiles (id) on delete set null,
  note       text,
  created_at timestamptz not null default now(),
  constraint staff_added_clients_note_len check (note is null or length(note) <= 500)
);

create index if not exists staff_added_clients_by_idx
  on public.staff_added_clients (added_by, created_at desc);

alter table public.staff_added_clients enable row level security;
revoke all on public.staff_added_clients from public, anon, authenticated;
grant  select, insert, delete on public.staff_added_clients to service_role;


-- ── 2. The "Send invite" link ───────────────────────────────────────────────

create table if not exists public.client_access_links (
  id          bigserial primary key,
  athlete_id  uuid not null references public.profiles (id) on delete cascade,
  -- Snapshot of the address the link was issued for. The preview shows it, and
  -- an address change after the fact should not quietly retarget a sent link.
  email       text not null,
  token_hash  text not null unique,
  created_by  uuid references public.profiles (id) on delete set null,
  expires_at  timestamptz not null,
  emailed_at  timestamptz,
  revoked_at  timestamptz,
  created_at  timestamptz not null default now(),
  constraint client_access_links_email_normalised
    check (email = lower(email) and position('@' in email) > 1 and length(email) <= 254),
  constraint client_access_links_token_hash_shape
    check (token_hash ~ '^[0-9a-f]{64}$'),
  constraint client_access_links_expiry_bounded
    check (expires_at > created_at and expires_at <= created_at + interval '31 days')
);

-- One live link per client. Expired links still count as live here, so the
-- next issue supersedes them explicitly rather than colliding.
create unique index if not exists client_access_links_one_live
  on public.client_access_links (athlete_id) where revoked_at is null;

create index if not exists client_access_links_athlete_idx
  on public.client_access_links (athlete_id, created_at desc);

alter table public.client_access_links enable row level security;
revoke all on public.client_access_links from public, anon, authenticated;
grant  select, insert, update on public.client_access_links to service_role;
grant  usage, select on sequence public.client_access_links_id_seq to service_role;


-- ── 3. May this person add a client for this coach? ─────────────────────────
--
-- Null means yes. Otherwise a short code the edge function turns into words.
-- Used by both halves of client-create, so the rule cannot drift between them.

create or replace function public.staff_add_client_refusal(p_actor uuid, p_coach uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_role   public.user_role;
  v_status public.profile_status;
  v_coach_role   public.user_role;
  v_coach_status public.profile_status;
begin
  select role, status into v_role, v_status from public.profiles where id = p_actor;
  if v_role is null or v_status <> 'active' then
    return 'forbidden';
  end if;
  if v_role = 'athlete' then
    return 'forbidden';
  end if;
  -- An admin passes profile_has_permission already; a coach needs the roster key.
  if not public.profile_has_permission(p_actor, 'manage_athletes') then
    return 'forbidden';
  end if;

  if p_coach is null then
    return 'coach_required';
  end if;
  -- A coach adds clients for themselves and nobody else. Placing an athlete
  -- with a colleague is roster placement, which 033 keeps for admins.
  if v_role = 'coach' and p_coach <> p_actor then
    return 'forbidden';
  end if;

  select role, status into v_coach_role, v_coach_status from public.profiles where id = p_coach;
  if v_coach_role is null or v_coach_role not in ('coach', 'admin') or v_coach_status <> 'active' then
    return 'bad_coach';
  end if;

  return null;
end $$;

revoke all on function public.staff_add_client_refusal(uuid, uuid) from public, anon, authenticated;
grant  execute on function public.staff_add_client_refusal(uuid, uuid) to service_role;


-- ── 4. client-create, before the auth user exists ───────────────────────────
--
-- Refuses every case where "add a client" would really mean "take somebody":
--
--   * an account already exists at that address, whatever its state. Moving an
--     existing athlete between coaches is the roster's job and needs an admin.
--   * the address is on coach_routing, which 011 Gate 2 would otherwise turn
--     into a coach account. An athlete invitation wins Gate 1 and would block
--     that coach from ever signing in as staff.
--   * a live invitation is open for that address from somebody else, or for a
--     staff role. 012 supersedes on insert, so going ahead would quietly revoke
--     a colleague's (or an admin's) invitation.
--
-- Then writes the athlete invitation, attributed to the caller. 012's insert
-- trigger is the real check on who may invite whom; this function never skips
-- it. The invitation lives one hour: it only has to survive until the auth user
-- is created a moment later, and `staff_add_client_abort` revokes it if that
-- fails. The token behind `p_token_hash` is thrown away by the caller, so this
-- invitation has no link anyone could open.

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

  -- One request at a time per address, so two clicks cannot both pass the
  -- checks below. Transaction-scoped; released when this call returns.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('staff_add_client:' || v_email));

  -- A cap that holds even if the edge function's own limiter is bypassed or
  -- broken. 50 a day is a busy intake week for one coach, not a scrape.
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
  -- 012's guards raise 22023 with a sentence. Hand the sentence back.
  when sqlstate '22023' then
    return jsonb_build_object('ok', false, 'code', 'refused', 'message', left(sqlerrm, 300));
end $$;

revoke all on function public.staff_add_client_prepare(uuid, text, text, text, uuid, text) from public, anon, authenticated;
grant  execute on function public.staff_add_client_prepare(uuid, text, text, text, uuid, text) to service_role;


-- ── 5. client-create, after the auth user exists ────────────────────────────
--
-- Binds the assignment to THIS request: the invitation must have been issued
-- by the caller and accepted by the account just created. That pair is what
-- stops this function being "assign any athlete to any coach" with extra steps.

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

  select exists (
    select 1 from public.invitations i
     where i.id = p_invitation_id
       and i.invited_by = p_actor
       and i.accepted_by = p_athlete
       and i.role = 'athlete'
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

  -- The 033 gate is admin-or-manage_staff for a CLIENT write. This runs as the
  -- service role on the strength of the binding above, and athlete_coaches_
  -- validate (023) still checks both roles and stamps assigned_by.
  insert into public.athlete_coaches (athlete_id, coach_id, assigned_by)
  values (p_athlete, p_coach, p_actor)
  on conflict do nothing;

  -- Phone is not a privileged column (011's guard clamps role, status and
  -- coach_slug only), so no ticket is needed.
  if v_phone is not null then
    update public.profiles set phone = v_phone where id = p_athlete;
  end if;

  insert into public.staff_added_clients (athlete_id, added_by, coach_id, note)
  values (p_athlete, p_actor, p_coach, nullif(left(btrim(coalesce(p_note, '')), 500), ''));

  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.staff_add_client_finish(uuid, bigint, uuid, uuid, text, text) from public, anon, authenticated;
grant  execute on function public.staff_add_client_finish(uuid, bigint, uuid, uuid, text, text) to service_role;


-- ── 6. client-create, when something failed halfway ─────────────────────────
--
-- Before the auth user exists: revoke the bridging invitation so it cannot
-- admit a later signup. After it exists: DELETE the invitation, because the
-- edge function is about to delete that auth user, and an accepted invitation
-- would block the delete (012 forbids editing accepted_by, which is what the
-- `on delete set null` would try to do).

create or replace function public.staff_add_client_abort(p_actor uuid, p_invitation_id bigint)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  delete from public.invitations
   where id = p_invitation_id and invited_by = p_actor and accepted_at is not null
     and note = 'Added by staff';

  update public.invitations
     set revoked_at = now(), revoked_by = p_actor
   where id = p_invitation_id and invited_by = p_actor
     and accepted_at is null and revoked_at is null;
end $$;

revoke all on function public.staff_add_client_abort(uuid, bigint) from public, anon, authenticated;
grant  execute on function public.staff_add_client_abort(uuid, bigint) to service_role;


-- ── 7. Send invite ──────────────────────────────────────────────────────────
--
-- Who may: an admin, a `manage_staff` holder, or a coach the athlete is
-- assigned to. A coach cannot send a link to somebody else's client.
--
-- The target must be an active athlete. A pending account is waiting for
-- approval and the ordinary invitation (invite-send) is the tool for it; a
-- suspended one should not be told how to sign in.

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
  v_actor  public.profiles%rowtype;
  v_target public.profiles%rowtype;
  v_id     bigint;
  v_exp    timestamptz := now() + interval '14 days';
begin
  select * into v_actor from public.profiles where id = p_actor;
  if v_actor.id is null or v_actor.status <> 'active' or v_actor.role = 'athlete' then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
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

  if not (
    v_actor.role = 'admin'
    or public.profile_has_permission(p_actor, 'manage_staff')
    or exists (select 1 from public.athlete_coaches ac
                where ac.athlete_id = p_athlete and ac.coach_id = p_actor)
  ) then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;

  -- Supersede, so a rotated link is a revoked link.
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

revoke all on function public.issue_client_access_link(uuid, uuid, text) from public, anon, authenticated;
grant  execute on function public.issue_client_access_link(uuid, uuid, text) to service_role;


-- ── 8. The landing page's preview ───────────────────────────────────────────
--
-- Anon-callable for the reason invitation_preview (012) is: the 256-bit token
-- is the argument, and without it nothing comes back. It answers who added you
-- and which address to use, and nothing that would sign anybody in.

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
    l.email,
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

revoke all     on function public.client_access_preview(text) from public;
grant  execute on function public.client_access_preview(text) to anon, authenticated, service_role;


-- ── 9. Not invited yet / Invite sent / Signed in ────────────────────────────
--
-- `last_sign_in_at` lives on auth.users, which no client role may read, and
-- should not: it is a fact about a person's behaviour. This hands it out per
-- client, only to staff who may already see that client's training:
--
--   * an admin or a manage_staff holder, for any athlete;
--   * a coach, for athletes assigned to them.
--
-- Ids the caller may not see are silently left out (the same answer as "no
-- such athlete"), and the list is capped so it cannot be used as a bulk read.

create or replace function public.client_access_status(p_athletes uuid[])
returns table (
  athlete_id         uuid,
  added_by_staff     boolean,
  added_at           timestamptz,
  invite_sent_at     timestamptz,
  invite_emailed_at  timestamptz,
  invite_expires_at  timestamptz,
  signed_in_at       timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  with me as (
    select p.id,
           (p.role = 'admin' or public.profile_has_permission(p.id, 'manage_staff')) as sees_all
      from public.profiles p
     where p.id = auth.uid() and p.status = 'active' and p.role in ('coach', 'admin')
  ),
  wanted as (
    select distinct x.id
      from unnest(coalesce(p_athletes, '{}'::uuid[])) as x(id)
     limit 1000
  )
  select
    t.id,
    s.athlete_id is not null,
    s.created_at,
    l.created_at,
    l.emailed_at,
    l.expires_at,
    u.last_sign_in_at
  from wanted w
  join me on true
  join public.profiles t on t.id = w.id and t.role = 'athlete'
  join auth.users u on u.id = t.id
  left join public.staff_added_clients s on s.athlete_id = t.id
  left join lateral (
    select cl.created_at, cl.emailed_at, cl.expires_at
      from public.client_access_links cl
     where cl.athlete_id = t.id and cl.revoked_at is null
     order by cl.created_at desc
     limit 1
  ) l on true
  where me.sees_all
     or exists (select 1 from public.athlete_coaches ac
                 where ac.athlete_id = t.id and ac.coach_id = me.id);
$$;

revoke all     on function public.client_access_status(uuid[]) from public, anon;
grant  execute on function public.client_access_status(uuid[]) to authenticated, service_role;


-- ============================================================
-- Verification (run by hand)
-- ============================================================
--
--   -- every function here is closed to the browser except the two meant for it
--   select p.proname, has_function_privilege('authenticated', p.oid, 'execute') as auth_exec,
--          has_function_privilege('anon', p.oid, 'execute') as anon_exec
--     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--    where n.nspname = 'public'
--      and p.proname in ('staff_add_client_refusal','staff_add_client_prepare',
--                        'staff_add_client_finish','staff_add_client_abort',
--                        'issue_client_access_link','client_access_preview',
--                        'client_access_status');
--   -- expect auth_exec true only for client_access_preview and client_access_status,
--   -- anon_exec true only for client_access_preview.
--
--   -- neither table is readable from a client role
--   set role authenticated; select count(*) from public.client_access_links;  -- permission denied
