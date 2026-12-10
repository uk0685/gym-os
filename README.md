# The Bodyline Gym OS

A single-page gym membership management app built with HTML, CSS, JavaScript, Node.js 26 built-in SQLite (`node:sqlite`), Express and SQLite.

## Features
- Public single-page gym website and dedicated owner login page
- Password-hashed owner account and protected dashboard/API
- Eight-hour server-side sessions and basic login rate limiting
- Dashboard with total, active, expiring and expired memberships
- Add, edit, search and delete-ready member API (deletion endpoint included)
- Membership plans, dates, fees and payment status
- Renewal history stored whenever a member is first added or renewed through the API
- Daily reminder job for the final 7 days before expiry, including expiry day
- Notification log with preview mode when WhatsApp is not configured
- Meta WhatsApp Cloud API template integration

## Requirements
- Node.js 26 or newer (uses the built-in `node:sqlite` module)
- npm

## Run locally
1. Extract the ZIP.
2. Open a terminal in the extracted `bodyline-gym-os` folder.
3. Install dependencies:
   ```bash
   npm install
   ```
4. Copy `.env.example` to `.env`. Set `PORT=3001`, then change `ADMIN_EMAIL` and `ADMIN_PASSWORD` to your own owner credentials. Use a unique password with at least 12 characters. Also update the gym owner's WhatsApp number if required. Never share your `.env` file.
5. Start the app:
   ```bash
   npm start
   ```
6. Open the public website at http://localhost:3001. Use **Owner login** to sign in, then the dashboard opens at http://localhost:3001/app.

The SQLite database is created automatically in `data/bodyline.db`. The first admin account is created from `ADMIN_EMAIL` and `ADMIN_PASSWORD` only if no admin account exists. Later changes to those environment values do not overwrite the saved account. The dashboard and management APIs require a valid owner session. This version uses Node.js built-in SQLite, so it does not need `better-sqlite3`, Python, or native build tools.

## Enable real WhatsApp reminders
1. Create/configure a Meta WhatsApp Business Cloud API app and connect a WhatsApp Business phone number.
2. Obtain a permanent/system-user access token and the Phone Number ID.
3. Create and get approval for a WhatsApp message template named `membership_expiry_reminder` (or change `WHATSAPP_TEMPLATE_NAME`).
4. Configure the template body with four text parameters in this order:
   - `{{1}}` member name
   - `{{2}}` gym name
   - `{{3}}` number of days remaining
   - `{{4}}` membership plan
5. Set these values in `.env`:
   ```env
   WHATSAPP_ENABLED=true
   WHATSAPP_ACCESS_TOKEN=your_token
   WHATSAPP_PHONE_NUMBER_ID=your_phone_number_id
   WHATSAPP_TEMPLATE_NAME=membership_expiry_reminder
   WHATSAPP_TEMPLATE_LANGUAGE=en
   OWNER_WHATSAPP=91XXXXXXXXXX
   ```
6. Restart the server.

**Consent and policy:** Collect and record member consent before sending WhatsApp messages. Use approved templates for business-initiated messages outside the customer service window. Make sure the member has provided a valid phone number including country code.

## Reminder behaviour
- Runs daily at the hour set by `REMINDER_HOUR` (default 9) in `TIMEZONE` (default Asia/Kolkata).
- Sends one reminder to the member and one to the gym owner per member per calendar day when expiry is 0 to 7 days away.
- A unique database constraint prevents duplicate sends for the same member, recipient and date.
- With WhatsApp disabled, entries are logged as `preview`, not sent.
- Use **Run reminder check now** in Notifications to test the workflow.

## Important production notes
This is a functional starter/MVP, not yet a hardened public production deployment. Before putting real member data online, deploy behind HTTPS, add database backups, audit logs, a password-change/reset workflow, stronger persistent rate limiting, security headers, consent tracking, and a proper deployment environment. The current owner authentication is a local MVP baseline, not a complete security audit. Do not expose it publicly until those production controls are in place.

## Membership plan and Indian phone updates
- Plans: 1 month, 3 months, 6 months and Annual.
- Phone input defaults to India (+91) and accepts a 10-digit mobile number.
- End date is automatically calculated from the selected plan and start date, including month-end and leap-year handling.
- Existing Monthly, Quarterly and Half-yearly plan labels are migrated to the new labels at startup.


## Phase 2: WhatsApp, payments and reports

### Payment management
- A `payments` ledger stores each payment separately with amount, date, method, reference and notes.
- Membership balances are calculated against the latest membership/renewal record.
- Payment status is derived from recorded receipts: Paid, Partially paid or Pending.
- New member registration captures the amount received immediately.
- The Payments screen allows the owner to record additional instalments against outstanding balances.
- Existing renewal rows marked Paid are imported into the payment ledger once at startup as legacy records. Existing pending/partial rows are not assigned guessed payment amounts.

### Reports
- Monthly collections are calculated from actual payment transactions, not membership fees.
- Reports show outstanding balances, new members, renewals, paid/partial/pending membership counts and expired memberships.
- Monthly payment transactions can be exported as CSV.

### WhatsApp reminder consent and activation
- Member reminders are sent only when the member's WhatsApp reminder consent checkbox is selected.
- Owner reminders continue to use `OWNER_WHATSAPP`.
- Set `WHATSAPP_ENABLED=true`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_TEMPLATE_NAME`, and `OWNER_WHATSAPP` in `.env` to activate the Meta WhatsApp Cloud API integration.
- The approved WhatsApp template must accept four body parameters in order: member name, gym name, days remaining, membership plan.
- Keep `WHATSAPP_ENABLED=false` while testing; preview records do not send messages.
- Obtain member opt-in and use approved templates before sending business-initiated messages.


## Membership pricing
- 1 month: ₹1,000
- 3 months: ₹2,200
- 6 months: ₹5,000
- Annual: ₹10,000
- The selected plan determines the fee in the Add Member form and renewal flow.
- The backend validates the plan price for new memberships and renewals. Existing member prices are preserved unless their plan is changed.

\n### Payment date handling\n- Payment entry accepts the browser's ISO date value and Indian DD-MM-YYYY / DD/MM/YYYY date strings, normalizing them to YYYY-MM-DD before saving.\n- The default payment date uses the computer's local calendar date to avoid UTC timezone date shifts.\n

### Member-wise report export
- The Reports CSV export now creates one row per member, rather than one row per payment transaction.
- Each row includes member contact details, current membership plan and dates, membership fee, amount paid for the current membership, outstanding balance, payment status, collections received in the selected report month, and last payment date.
- CSV uses standard CRLF row separators and a UTF-8 BOM for spreadsheet compatibility.
