# VELTASK — Academic & Group Task Management Platform
*"Plan Together. Work Smarter. Finish on Time."*

Stack: static frontend + Vercel serverless API + **Neon Postgres** + Vercel Blob (file uploads) + Vercel Cron (deadline reminders). Source lives on GitHub; every push deploys.

## What changed from the Firebase version

| Firebase | Now |
|---|---|
| Firebase Auth | Email + password in Postgres (bcrypt), signed httpOnly cookie session (JWT). Verification and reset emails via Resend (optional) |
| Firestore + real-time listeners | Postgres tables (`db/schema.sql`) + `/api` routes. The UI re-syncs every 20 s and after each action |
| Firebase Storage | Vercel Blob (`/api/upload`) |
| Cloud Function + FCM | Vercel Cron (`/api/cron/reminders`, daily) writes 3-day / 1-day / due-today notifications. Browser alerts appear while the app is open |
| Firestore security rules | Enforced in the API: every query is scoped to the signed-in user, and group data requires membership |
| Guest session in localStorage | "Instant Evaluator" creates a real temporary demo account on the server (auto-deleted after 7 days) |

Also fixed: `index.html` never loaded Tailwind (all the utility classes were unstyled), and joining a group by invite code only worked if you could already see the group.

## Project structure
```
public/            index.html, css/styles.css, js/app.js   (static site)
api/index.js       one serverless function for every /api/* route (vercel.json rewrites /api/:path* to it)
api/cron/reminders.js   daily reminder job
lib/               db, auth, routes, reminders, email helpers
db/schema.sql      Postgres schema (idempotent)
scripts/migrate.js applies the schema:  npm run migrate
vercel.json        output dir + cron schedule
.env.example       every environment variable
```

## Deploy (about 15 minutes)

### 1. GitHub
```bash
cd veltask-neon
git init && git add . && git commit -m "Veltask on Neon + Vercel"
git branch -M main
git remote add origin https://github.com/<you>/veltask.git
git push -u origin main
```

### 2. Neon database
1. Create a project at https://neon.tech (pick a region near your users).
2. Dashboard → **Connect** → copy the connection string.
3. Create the tables from your machine:
   ```bash
   npm install
   DATABASE_URL="postgresql://…neon.tech/neondb?sslmode=require" npm run migrate
   ```
   This also creates the admin account (see below). Set `ADMIN_EMAIL` / `ADMIN_PASSWORD` first to choose your own; otherwise a random password is printed once.
   (Pasting `db/schema.sql` into Neon's SQL Editor creates the tables only, not the admin.)

### 3. Vercel
1. https://vercel.com/new → import the GitHub repo. Framework preset: **Other**. No build command needed.
2. **Storage** tab → *Create* → **Blob** → connect it to the project (adds `BLOB_READ_WRITE_TOKEN`).
   *Optional shortcut:* Storage → Neon integration adds `DATABASE_URL` for you.
3. **Settings → Environment Variables** (see `.env.example`):
   - `DATABASE_URL` — from Neon
   - `JWT_SECRET` — `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`
   - `CRON_SECRET` — any long random string (Vercel then authenticates the daily cron automatically)
   - optional: `RESEND_API_KEY`, `EMAIL_FROM`, `APP_URL`, `REMINDER_TZ`
4. Deploy. Open `/api/health` — it should return `{"ok":true}`.

### Local development
```bash
cp .env.example .env     # fill it in
npm install && npm run migrate
npx vercel dev
```

## Things to know
- **Email**: without `RESEND_API_KEY`, verification/reset links are printed in the Vercel function logs instead of being emailed. Create a free Resend account and verify a domain to send real mail.
- **Uploads** are limited to ~4 MB (Vercel serverless request limit); avatars 3 MB. Larger files need Vercel Blob client uploads.
- **Cron**: Vercel Hobby allows one run per day (set to 06:00 UTC ≈ 07:00 Lagos). "Scan Deadlines" in the dashboard runs the same check on demand. Reminder day-boundaries use `REMINDER_TZ` (default `Africa/Lagos`).
- **Group tasks** can be updated by any group member (same as the old rules).
- Login has no rate limiting yet; before a public launch, add Vercel's Firewall rate limit on `/api/auth/*`.

## Admin account
`npm run migrate` creates (or promotes) an admin user: email from `ADMIN_EMAIL` (default `admin@veltask.app`), password from `ADMIN_PASSWORD` or a random one printed once. Sign in normally; `profile.role` is `admin` and `GET /api/admin/stats` returns site totals for admins only. Change the password after first login.
