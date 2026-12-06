# Bruner Carnivale Venice 2027

Private guest site for **Bruner Carnivale Venice 2027** — [bcv2027.com](https://bcv2027.com).

**Save the Date: February 5 & 6, 2027 — Venice, Italy.** Aileen & Chris Bruner's
(late) 25th wedding anniversary celebration, held during Carnevale di Venezia.

- Fully private: email must be on the whitelist, then guests create a password
- Auth + whitelist: **Supabase**
- Hosting: **GitHub Pages** (static shell)

## Guest flow

1. Enter email → humorous “checking the list…”
2. Not whitelisted → polite denial
3. Whitelisted → create password (first visit) or sign in
4. Returning guests can reset a forgotten password or resend confirmation
5. Signed-in guest home: **RSVP**, download a measurement form and email it to
   Claudia, then join **WhatsApp** if coming
6. Aileen, Chris, and Claudia (hosts) also see a **guest responses** workspace where they can search/filter the list, add/edit/remove invited guests, set or clear guest and companion RSVPs, add/edit/remove companions, promote a companion to an invited guest, and download the CSV

## Guest whitelist

Managed in the Supabase table `allowed_emails`, which is the source of truth.

`supabase/guests.sql` loads the guests we have addresses for (from
`NameEmail.xlsx`) and is safe to re-run. **It is gitignored on purpose** — this
repo is public, and that file holds real names and email addresses. Keep your
local copy, or regenerate it from the spreadsheet; never commit it.

A few people are on the list but have no email yet; they're listed in a
comment at the bottom of that file. Add each one as their address turns up:

```sql
insert into public.allowed_emails (email, note)
values ('friend@example.com', 'Tom Chapman')
on conflict (email) do nothing;
```

They open the site, enter that email, and create their own password.

## Supabase setup (one-time)

1. Create a project at [supabase.com](https://supabase.com).
2. **SQL Editor** → New query → paste and run all of [`supabase/schema.sql`](supabase/schema.sql).
3. **Authentication → Providers → Email**: Email must be **Enabled**. Leave other providers off.
4. **Authentication → URL Configuration**: set the Site URL to `https://bcv2027.com` and add these Redirect URLs so confirmation and password-reset links return to the site:
   - `https://bcv2027.com/**`
   - `http://127.0.0.1:8765/**` (local preview only)
5. **Authentication → Providers → Email → Confirm email**: turn this **Off**. Guests can then create a password and enter immediately. If it stays on, they must confirm by email first; the site can resend that message, but sign-in will fail until they do.
6. **Project Settings → API**: copy the **Project URL** and **publishable** (or legacy anon public) key into [`config.js`](config.js):

```js
window.BCV_CONFIG = {
  supabaseUrl: "https://xxxx.supabase.co",
  supabaseAnonKey: "sb_publishable_...",
  whatsappGroupUrl: "https://chat.whatsapp.com/YOUR_INVITE",
};
```

Never put the **service_role** or secret key in this repo or in the browser.

7. Commit/push `config.js` (the publishable key is public by design) or inject it in deploy — either is fine.
8. Local preview:

```bash
cd ~/Code/bcv2027
python3 -m http.server 8765
```

On Windows without Python, any static server works — e.g. with Node installed:

```bash
npx serve -l 8765
```

Open http://127.0.0.1:8765 (ES modules need a local server, not `file://`).
Add `?preview` to skip the gate and review layout (`http://127.0.0.1:8765/?preview`).

## RSVP (existing project)

If the site is already live, also run [`supabase/rsvp.sql`](supabase/rsvp.sql) in the
SQL Editor. That adds:

- `allowed_emails.is_host` — Aileen, Chris, and Claudia are flagged; add another host with
  `update public.allowed_emails set is_host = true where email = 'you@example.com';`
- `rsvps` — one Yes / No / Maybe per invited email, changeable anytime
- RPCs: `get_my_rsvp`, `set_my_rsvp`, `i_am_host`, `guest_rsvp_report`
- Host-management RPCs: `host_add_guest`, `host_update_guest`, `host_remove_guest`,
  `host_set_rsvp`, `host_upsert_companion`, `host_remove_companion`, and
  `host_promote_companion`

Guests never see the full list. Only hosts can load the report (name, email,
RSVP, whether they have created an account, `companion_of`, and `is_host`).

### Host guest management

**One-time update:** before using the new controls on an existing project, paste
and run the current `supabase/rsvp.sql` in the Supabase SQL Editor. It is additive
and safe to re-run. `supabase/schema.sql` contains the same host/RSVP block for
fresh projects.

Hosts see a **Guest responses** workspace on the signed-in page:

- Search by guest/companion name or email, filter by RSVP status, and switch
  between guests and companions. Filters only change the rendered list; summary
  totals and CSV export always use the full report.
- Add an invited guest, edit a guest’s name or email, and remove a non-host guest
  after a confirmation. Host rows cannot be removed, and the signed-in host
  cannot change their own email.
- Set Yes / Maybe / No or Clear inline for any guest or companion. Summary totals
  and the CSV source refresh immediately after every change.
- Add or edit the companion attached to a guest, remove the companion, or promote
  the companion to an invited guest with a validated email. Promotion copies the
  companion’s RSVP/timestamp and removes the companion row atomically.

All write RPCs are `security definer`, start with an `is_host` guard, and reject
non-hosts with `Not authorized`. Email and status inputs are validated in the
database. Changing a guest email moves their `rsvps` row and any
`guest_companions` row to the new address. There are no client table policies or
direct table grants; guests and hosts only reach data through RPCs.

On localhost, `?preview` uses an in-memory copy of the report so every host
control can be exercised without Supabase. Preview changes last for the page
session only; signed-in Supabase mode calls the RPCs and reloads the report.

### Companions without email addresses

`guest_companions` holds one additional attendee per invited email, keyed by
`guest_email`. Run the current `supabase/rsvp.sql` to add this table and include
companions in the host report. Its rows are private and managed through the host
UI or RPCs. A companion counts separately in RSVP totals and CSV exports; their
email is blank and `companion_of` identifies the invited guest they belong to.
They receive website access once promoted or given their own invite email.

The host UI can add/edit/remove a companion and set their RSVP. Promotion asks
for the companion’s email, creates the `allowed_emails` row, transfers the RSVP,
and deletes the companion row in one transaction. The equivalent SQL remains
available for dashboard use:

```sql
insert into public.guest_companions (guest_email, name, status)
values ('friend@example.com', 'Friend’s +1', 'yes');
```

Companion RSVPs are managed separately from the invited guest’s own response.

## WhatsApp group

Put the invite URL in `config.js` as `whatsappGroupUrl`. The signed-in page then
shows a link and a QR code. Leave it blank to hide that card.

## Deploy

Pushes to `main` publish via GitHub Pages. Custom domain: `bcv2027.com` (`CNAME` file).

## Project layout

| Path | Purpose |
|------|---------|
| `index.html` | Gate + private shell |
| `app.js` | Supabase auth, guest RSVP, and host management |
| `config.js` | Supabase URL + publishable key |
| `styles.css` | UI |
| `supabase/schema.sql` | Whitelist table, RPC, signup trigger, RSVP + host management |
| `supabase/rsvp.sql` | Additive RSVP + host management for the existing project |
| `supabase/guests.sql` | Guest email whitelist — **gitignored, local only** |
| `images/` | Venice skyline + Carnevale mask illustrations |
| `files/` | Guest measurement PDFs (men’s and women’s) |
| `tests/test_host_management.py` | Static host-management regression checks |

## Checks

```bash
python -m pytest -q tests/test_site_baseline.py tests/test_host_management.py
```

## Security notes

- Full email list is **not** readable by the client; only `is_email_allowed(email)` → true/false.
- Signups are blocked in the database if the email is not whitelisted (even if someone calls the Auth API directly).
- Private **content** should stay behind auth as we add it; avoid putting sensitive details only in git if the repo is public (we can move rich content into Supabase later).
