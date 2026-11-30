# Accounts, sign-in, and invitations

Axis is **invite-gated**. Anyone may create an account; nobody gets in without
something vouching for their address.

---

## The shape of it

```
auth.users  ──trigger──▶  profiles     role: athlete | coach | admin
   │                        status: pending | active | suspended
   │                        coach_slug: the calendar, for staff
   │
   ├─ password
   ├─ magic link      all three land on the SAME trigger.
   └─ Google          There is no provider-specific path, so there is no
                      provider-specific way around the gate.
```

`handle_new_user` (011) fires on the `auth.users` insert and decides the status.
Three things can open an account:

1. **A live invitation for that address.** Athletes and staff alike.
2. **A `coach_routing` row for that address.** How the five people already on the
   roster keep working, and how a coach added to the roster later makes their own
   account without needing an invitation.
3. **An admin**, by hand, in the portal.

Everything else lands at `pending` and sees `/pending`.

### Why signup is open when admission is not

Refusing the signup would mean the form has to tell a stranger whether an
invitation exists for an address they typed, which is an invitation oracle. It
would also break the ordinary case: somebody applies, signs up while they wait,
and is accepted afterwards.

---

## The invitation has two halves, and both matter

**The token half.** 32 random bytes, generated in `invite-send`, and only its
SHA-256 reaches the database. The plaintext exists in exactly two places ever:
the link in the email, and the response that created it. A leaked backup or an
over-broad SELECT yields hashes, not working links.

It follows that **a pending invitation's link cannot be re-shown**. "Send a new
link" issues a fresh invitation that supersedes the old one — which is a feature,
because it means a rotated link is also a revoked link.

**The email half.** The row also carries the address in plaintext, and
`handle_new_user` matches on it. This is what makes Google sign-in work: somebody
invited who never opens the link and simply clicks "Continue with Google" a week
later is let straight in.

So the token is what makes the landing page say *"Ronnie invited you to coach"*.
The email is what makes the invitation actually take effect. Neither alone is the
whole system — 559flawless has the first, Fresno Skillshare has the second, and
this has both.

### Who may invite whom, and where that is enforced

| Inviter | May invite |
|---|---|
| `coach` (active) | athletes |
| `admin` (active) | athletes, coaches, admins |
| suspended / pending | nobody |

The rule lives in the **`invitations_before_insert` trigger**, and it checks the
role of `invited_by` rather than of `auth.uid()`. That distinction is the whole
point: `invite-send` inserts with the service role, which bypasses RLS entirely,
so a rule that lived in the function would be a rule one bug could remove.
Triggers fire for the service role too, and `invited_by` is NOT NULL — so there
is no caller, not the anon key, not the service key, not psql, that can produce a
staff invitation attributed to a non-admin.

The RLS policies encode the same rule for callers that *are* subject to RLS. Both
exist on purpose.

### An invitation cannot be edited

`invitations_before_update` raises on any change to the email, the role, the
coach_slug, the token or the expiry. Revoking is the only permitted edit.
Otherwise the tier check could be sidestepped by inserting an athlete invitation
and editing it up to `admin`.

---

## Accepting an application invites the athlete

`leads` has had `new → reviewed → accepted → declined` since 001, and accepting
one never did anything. Now a trigger on the status change (013):

- **already active** → nothing. Re-accepting must not disturb somebody already in.
- **account sitting at `pending`** → activate it directly. An invitation would
  never be seen; `handle_new_user` fires once and theirs has already happened.
- **no account** → leave an invitation.

Failures here are **swallowed**, and this is the one place in the codebase that
does that deliberately. The guards raise for ordinary situations — the address
already has an account, the inviter is suspended — and none of them are a reason
to refuse to accept an application. The lead is the record that matters.

---

## The ordering gap, and how it is closed

`handle_new_user` fires **once**, at signup. Somebody who signs up *before* being
invited would sit at `pending` for ever, because the invitation issued afterwards
is never looked at again.

`claim_pending_invite()` closes it. The `/pending` screen calls it on load and on
"Check again". It takes **no arguments** — the address it matches on is the
signed-in user's own, read server-side — so there is no parameter that says "make
me a coach", only "look again at me".

`/pending` also subscribes to the signed-in user's own profile row, so an admin
activating them takes effect without a reload.

---

## A coach adds a client without inviting them (052)

Staff can put a client on the roster by typing a name and email (phone and a
staff note are optional). Nothing is emailed. The client is usable at once:
training blocks, forms, threads, notes and billing all hang off `profiles.id`,
so the account has to exist. Later, from the client's row, staff press **Send
invite** and get a link to hand over.

Where: the coach portal's **Clients** tab (the coach portal (Clients is its landing)) and the
admin CRM **Roster** board (the Add client button, plus a badge and Send invite on
every card).

### How the account is made, without a new bypass

`client-create` (edge function, verify_jwt ON, service role inside):

1. Verifies the caller from their JWT: an active coach or admin, holding
   `manage_athletes` (admins always do). A coach can only add for themselves; an
   admin picks the coach.
2. `staff_add_client_prepare` refuses anything that would really be "take
   somebody" (below), then inserts an ordinary **athlete invitation attributed to
   the caller**. `invitations_before_insert` (012) is still what decides the
   caller may invite an athlete. The token is random and thrown away, so this
   invitation has no link, and it expires in an hour.
3. `auth.admin.createUser({ email, email_confirm: true })`, no password. The
   admin API sends no mail. `handle_new_user` (017) sees a confirmed address,
   `admit_confirmed_user` finds the invitation (Gate 1), and the profile is an
   active athlete. That is the only privileged write, and it is 017's.
4. `staff_add_client_finish` inserts the `athlete_coaches` row with the service
   role. 033 limits client writes to that table to admin or `manage_staff`,
   because a coach who could write it could attach themselves to any athlete and
   then message them. This insert cannot do that: it only runs for the athlete
   whose invitation was **issued by the caller and accepted by the account made
   in this request**, and a coach can only name themselves as the coach.
   `athlete_coaches_validate` (023) still checks both roles.

Anything failing after step 2 is unwound: the invitation is revoked (or deleted,
once accepted) and the half-made auth user is deleted. The delete needs the
invitation gone first: 012 forbids changing `accepted_by` on an accepted
invitation, and the FK's `on delete set null` is exactly that change.

**Refusals** (staff-facing sentences, never silent):

| Case | What staff read |
|---|---|
| The email already has an account (any status) | Ask an admin to assign them from the roster |
| The account is pending | Ask an admin to approve and assign them |
| The email is on `coach_routing` | It belongs to a coach, so it cannot be a client |
| A live invitation from someone else, or for a staff role | Ask an admin first (012 would otherwise supersede it) |
| A bridging invitation for the address is already live | `in_progress`: another Add client for it is mid-flight (054) |
| More than 50 added by this person in 24 hours | Try again tomorrow |

A coach sees one sentence for the account-related refusals ("ask an admin"),
because the detailed codes would tell any coach session which addresses have
accounts. Admins get the detail. The coach's own earlier ordinary invitation
for the address is superseded by the bridging one, so that emailed link stops
working; Send invite from the roster replaces it.

There is also a per-caller limiter in the function (30 an hour, `rate_limit_hit`).

### Why `email_confirm: true` does not hand the account to anyone

F8 in 017 says an address nobody has proven belongs to nobody, and it is the
reason Confirm email must be ON. Marking this one confirmed is safe because
the account has **no credential anybody holds**: Supabase generates a random
64-character password nobody is told (it never creates a passwordless user),
and there is no OAuth identity.
The coach who typed the address gets nothing they could sign in with. Every way
in goes through the mailbox or through Google vouching for that same address:

| What the client does | What Supabase does | Works? |
|---|---|---|
| **Continue with Google** with that address (redirect or the GIS ID-token button) | Automatic identity linking: the Google identity is linked to the existing user with the same email. No new `auth.users` row, so `handle_new_user` does not fire again | Yes |
| **Email me a sign-in link** (`signInWithOtp`) | Mails a magic link to the existing user | Yes, if mail can reach them (below) |
| **Set a password** via reset (`resetPasswordForEmail`) | Mails a recovery link; `/reset-password` sets the first password | Yes, same mail caveat |
| **Sign up with a password** on `/signin` | For an existing confirmed address Supabase returns a look-alike success and sends nothing; the account is not changed | No, and harmless. The welcome page does not offer it |
| Someone else signs up with a password using that address | Same look-alike success; they get nothing | No access |
| Someone else uses Google with an account whose verified email is that address | They are that mailbox, by Google's word | Same as the owner |

The Supabase identity docs say linking only happens to a user whose email is
verified, and that when a new identity is linked, other **unconfirmed**
identities on that user are removed (the pre-account takeover defence). Ours is
confirmed, so nothing is removed and linking proceeds.

**Not verified here** (no live project was touched): that the GIS ID-token
path (`signInWithIdToken`) links identically to the redirect OAuth path; the exact
`createUser` error code for an existing address (handled as 422 /
`email_exists` / `user_already_exists`); and the sign-up look-alike response,
which the JS reference only describes as "may hide this information". Test each
once on staging.

**Mail caveat.** Magic links and resets are sent by Supabase Auth's mailer, not
Resend. Supabase's built-in SMTP only delivers to members of the project's
team (about 2 messages an hour), so until **custom SMTP** is configured under
Authentication, Emails, SMTP Settings, clients outside the team can only get in
with Google. That is a project setting, not code.

### Send invite (client-invite) and the welcome page

`client-invite` (edge function, verify_jwt ON) is the sibling of invite-send for
someone who already has an account. Who may send: an admin, a `manage_staff`
holder, or a coach the athlete is assigned to (decided in
`issue_client_access_link`). The target must be an active athlete; pending
accounts get the ordinary invitation, suspended ones get nothing.

Same token design as invitations: 32 random bytes minted in the function, only
the SHA-256 in `client_access_links`, the plaintext only in the response and the
email, one live link per client, and a new link revokes the old one in the same
statement. It always returns the link for **Copy link**; it also emails it when
`RESEND_API_KEY` is set, and records `emailed_at`.

`/welcome/<token>` (`ClientWelcomePage`) calls `client_access_preview` (anon,
token-gated, like `invitation_preview`) and says "Coach X added you to Axis".
The preview reports the account's **current** email (054), not the one the
link was issued to. The token is not passed along as `?next=`: after signing
in, the callback routes the client to their account like any other sign-in.
**The link is not a credential**: it signs nobody in. It offers Google (with
`login_hint` set to the address), an email sign-in link, and "set a password"
(a reset), and tells them not to create a new account. Signed in as somebody
else, it says which address the link is for. The token is redacted from
pageviews (`/welcome/:token`) the same way `/invite/` is.

### The badge: Not invited yet / Invite sent / Signed in

`client_access_status(uuid[])` (definer, authenticated) returns, per athlete,
whether staff added them, the newest live link's sent / emailed / expiry times,
and `auth.users.last_sign_in_at`. Callers: admins and `manage_staff` holders for
any athlete, a coach only for athletes assigned to them; anything else is
silently left out. auth.users is never exposed directly. The UI derives the
badge (`src/lib/coachAddedClients.ts`): signed in beats everything, an expired
link reads "Invite expired", otherwise "Invite sent <date>" or "Not invited yet".

### Deploy

```bash
supabase db push                                # 052
supabase functions deploy client-create         # verify_jwt stays ON
supabase functions deploy client-invite         # verify_jwt stays ON
```

Secrets are the existing ones: `SITE_URL`, optional `RESEND_API_KEY` and
`BOOKING_FROM_EMAIL`, `RATE_LIMIT_SALT`. Add
`https://<site>/welcome/*` coverage to the Redirect URLs only if your list is
path-specific (the magic link returns through `/auth/callback?next=/welcome/...`,
which is already listed).

---

## Routes

| Path | What it is |
|---|---|
| `/signin` | Google, password, magic link, sign-up, password reset — one page, five modes |
| `/auth/callback` | Where every provider returns. Waits for the session, then routes by role |
| `/invite/<token>` | The invitation landing page. Previews who invited you, then signs you in |
| `/welcome/<token>` | Send-invite landing page for a client staff already added (052). Previews, then offers Google, email link, or a password reset |
| `/pending` | Signed in, not yet admitted |
| `/account` | The athlete's own bookings |
| `/admin` | Master portal — admins |
| `/admin/<slug>` | A coach's own portal |

`homeFor(profile)` in `src/lib/authRoute.ts` is the single answer to "where does
this person belong". Status is tested before role: a suspended admin is not an
admin, and sending them to a portal produces an empty screen full of permission
errors instead of the sentence explaining why.

`?next=` is validated by `safeNext` — an unvalidated `next` on a sign-in page is
a phishing primitive, and `//evil.com` is the case a naive `startsWith('/')`
misses.

---

## Setting it up

### 1. Migrations

```bash
supabase db push     # 007 (fixed), 008, 009, 010, 011, 012, 013
```

**007 had never applied.** Two defects stopped it, both found by running the
chain rather than reading it:

- `ends_at` was declared `generated always as (booked_at + make_interval(...))`.
  The `+` operator on `timestamptz` is only STABLE — an interval carrying months
  or days must be resolved against the session TimeZone — and a generated column
  requires an immutable expression. Postgres rejected the ALTER, and since the
  file is one transaction, everything after it too. It now goes through
  `booking_ends_at()`, an immutable wrapper that is honest: an interval built
  from minutes alone genuinely is zone-independent.
- `on conflict (booking_id)` could not infer `coach_calendar_busy_booking_idx`,
  which is a **partial** unique index — inference requires the statement to
  repeat the predicate. One occurrence was inside `bookings_mirror_to_busy`, so
  it would have failed on **every booking insert**.

If your database somehow does have parts of 007, everything in it is
`if not exists` / `or replace` and re-running is a no-op.

**Read the backfill in 011 §7 before running it.** It is the step that decides
whether the portals survive the migration: `is_content_admin()` and
`current_coach_slug()` are rewired to read `profiles`, and every existing auth
user has no row until the backfill makes one. Afterwards, verify:

```sql
select email, role, status, coach_slug
  from public.profiles where coach_slug is not null order by coach_slug;
```

Every coach must be there and `active`. If one is missing they cannot open their
portal — fix it by hand before anyone notices.

Anyone in `auth.users` who is *not* on the roster becomes a pending athlete.
That is correct for an invite-gated site, but a test account made in the
dashboard lands there too.

### 2. Google

Supabase dashboard → **Authentication → Providers → Google**. Client ID and
secret come from Google Cloud, and Supabase's own callback
(`https://<ref>.supabase.co/auth/v1/callback`) must be an authorised redirect URI
on the Google side.

### 2b. Google's own button (removes "continue to <ref>.supabase.co")

The redirect flow sends Google's consent screen Supabase's callback, so Google
names `<ref>.supabase.co`. `GoogleSignIn` (src/pages/auth/GoogleSignIn.tsx)
instead renders Google Identity Services' button: Google returns an ID token to
the page, `signInWithGoogleIdToken` hands it to Supabase with a nonce, and the
popup names this site. It lands on the same `handle_new_user` trigger.

To turn it on:

1. Google Cloud → APIs & Services → Credentials → the web client Supabase uses →
   **Authorized JavaScript origins**: add every origin the app is served from
   (and `http://localhost:5173`).
2. Vercel → Environment Variables: `VITE_GOOGLE_CLIENT_ID` = that client ID,
   then redeploy (Vite inlines it at build time).

Order matters: with the variable set but the origin missing, the button renders
and Google refuses it. Unset, or if Google's script fails to load, the original
redirect button is used. The CSP in BOTH `index.html` and `vercel.json` allows
`https://accounts.google.com/gsi/` for script, style, connect and frame.

### 3. Redirect allow-list

**Authentication → URL Configuration → Redirect URLs.** Add every origin the app
is served from, with the callback path:

```
https://axistrainingsystems.com/auth/callback
http://localhost:5173/auth/callback
```

A missing entry here is the single most common failure: the sign-in appears to
work, the browser comes back, and no session is created. `/auth/callback` has a
timeout branch that says exactly this rather than spinning.

### 4. Function and secrets

```bash
supabase functions deploy invite-send      # verify_jwt stays ON
supabase secrets set SITE_URL=https://axistrainingsystems.com
```

`invite-send` reuses `RESEND_API_KEY` and `BOOKING_FROM_EMAIL` from the booking
system. Without a Resend key the invitation is still **created and still
effective** — the email match does not need the mail to have arrived — and the
panel shows the link so it can be sent by hand.

---

## Things worth knowing

- **`security_invoker` on `my_bookings`.** RLS is row-level and cannot withhold a
  column, so a policy letting a client read their own booking row also hands them
  `coach_notes` — the coach's private assessment of the person reading it. The
  view is the projection; the policy underneath is still what decides which rows.
- **The `axis.privileged_write` bypass.** `profiles_guard_privileges` clamps
  `role`, `status` and `coach_slug` for any non-admin writer, which is what stops
  the sensible "update your own profile" policy from also being "make yourself an
  admin". Three definer functions set a transaction-local bypass immediately
  before one UPDATE and clear it immediately after. `set_config(..., true)` is
  transaction-scoped and cannot leak.
- **Route guards are signage, not security.** Every table is governed by RLS
  written against `current_coach_slug()` and `is_axis_admin()`. `useRequireRole`
  exists so an athlete who reaches `/admin` gets an explanation instead of a dozen
  silently empty panels.

## Still missing

- **No user-management screen.** An admin can change a role only in SQL. The
  policy and the guard are both in place for one; the UI is not built.
- **No suspension UI** for the same reason, though `status = 'suspended'` is
  honoured everywhere, including by `/pending`.
- **Athletes see bookings and nothing else.** No programming, no messaging, no
  intake forms.
