# The Bodyline Gym OS (Neon PostgreSQL)

Gym membership management app using Node.js, Express and Neon PostgreSQL.

## Features
- Public landing page and owner login
- Hashed owner passwords and protected API sessions
- Dashboard, member management, renewals and fixed membership prices
- Payment ledger, partial payments, monthly reports and member-wise CSV export
- WhatsApp reminder preview and Meta Cloud API template support

## Requirements
- Node.js 20+
- Neon PostgreSQL database

## Local setup
1. Copy `.env.example` to `.env`.
2. Set `DATABASE_URL` to the Neon connection string. Keep it private.
3. Set `ADMIN_EMAIL` and a strong `ADMIN_PASSWORD` (at least 12 characters).
4. Run `npm install`.
5. Run `npm start` and open http://localhost:3000.

The app creates its PostgreSQL tables automatically at startup. If the `admins` table is empty, it creates the initial owner from `ADMIN_EMAIL` and `ADMIN_PASSWORD`. If an admin already exists, changing those environment variables does not reset that account's password.

## Render deployment
- Build command: `npm install`
- Start command: `npm start`
- Add `DATABASE_URL`, `NODE_ENV=production`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `GYM_NAME`, `TIMEZONE=Asia/Kolkata`, `REMINDER_HOUR=9`, and `WHATSAPP_ENABLED=false` as Render environment variables.
- No Render persistent disk is required. PostgreSQL data lives in Neon.
- Do not set `DB_FILE`.

## Important notes
- Do not commit `.env`, credentials, or database connection strings.
- Render Free web services sleep when idle. In-process `node-cron` reminders do not run while the service is asleep. Reliable scheduled reminders require an external scheduler/always-on worker; test this separately before relying on reminders.
- Keep WhatsApp disabled until Meta credentials and an approved template are configured.
