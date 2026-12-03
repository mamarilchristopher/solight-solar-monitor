# SoLight Solar Monitor

In-house monitoring for SoLight Solar PH systems: live output, today's and 30-day energy, grid import and export, building load, harvest efficiency (performance ratio), peso savings and live weather at each site. SoLight staff see every plant; each client signs in and sees only their own.

Stack: Next.js 16 on Vercel (Singapore, `sin1`), Supabase Postgres + Auth (Singapore), SolisCloud Platform API, Open-Meteo weather.

## How it works

- **Poller** (`/api/cron/poll`, Vercel Cron every 5 minutes) is the only thing that calls brand APIs. One queue per account at no more than 1 request a second, 15 s timeouts, retry and backoff. Between 7 PM and 5 AM it takes snapshots and alarms every 15 minutes (load and battery keep moving after sunset). After midnight each finished day is closed from the brand's own daily totals and marked final. A lock per account and a 4-minute budget keep runs from overlapping.
- **Weather**: Open-Meteo, cached 1 hour, one call per location. The free API is for non-commercial use; for SoLight's commercial use buy a plan and set `OPEN_METEO_API_KEY`. The UI credits Open-Meteo (CC BY 4.0).
- **Housekeeping**: Supabase pg_cron runs `rollup_old_readings()` nightly at 1 AM Manila (5-minute readings older than 90 days become hourly; weather older than 14 days is deleted).
- Pages read only from Supabase. Row-level security limits each client to their own plants.
- **Brand adapters** (`src/lib/adapters`) turn each brand's API into one data model. Solis and a mock adapter exist now. Adding Huawei, Growatt, Sungrow or Deye is a new adapter file plus one line in `adapters/index.ts`.
- **Demo mode**: without Supabase settings, the app runs on simulated plants with no sign-in. Use `?as=c-solight` to preview a client's view.

## Run locally

```bash
npm install
npm run dev        # http://localhost:3000, demo mode
npm test           # unit tests
npm run lint       # type check
```

## Go live

1. **Supabase**: create a project in Singapore. In SQL Editor, run `supabase/migrations/0001_init.sql`. Under Authentication > URL Configuration, set the Site URL to your app URL and add `https://<your-domain>/auth/callback` as a redirect URL.
2. **Vercel**: import this repo (Pro plan for the 5-minute cron). Add the variables from `.env.example`. Generate `CRON_SECRET` with `openssl rand -hex 32`.
3. **SolisCloud secret**: put the KeySecret only in Vercel as `SOLIS_KEY_SECRET`. Never paste it in chat, email or this repo.
4. **First admin**: the app is invite only, so in Supabase go to Authentication > Users > Invite user with your email. Then run in SQL Editor:
   ```sql
   insert into memberships (user_id, role)
   select id, 'staff_admin' from auth.users where email = 'YOUR-EMAIL';
   ```
5. Open `/admin`, add the SolisCloud account (KeyID, secret env var `SOLIS_KEY_SECRET`). Plants appear after the next daytime poll. Assign each plant to a client and invite the client's email.

## Checking Solis field names

Solis names some fields differently by account type. With the real key in your shell (not in a file):

```bash
SOLIS_KEY_ID=... SOLIS_KEY_SECRET=... npm run solis:probe
```

It prints the raw power and energy fields and what the app reads from them.

## Metrics

- Performance ratio = kWh produced ÷ (kWp × sunlight on the panels in kWh/m²). Healthy is 75 to 85%; below 70% is flagged.
- Savings = (solar used directly + battery discharge) × import rate + export × export rate. Rates are set in Admin, per plant or as the default.
- CO₂ avoided uses 0.7 kg per kWh.
