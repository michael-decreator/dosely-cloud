# Dosely — combined cloud release candidate
**One pharmacy, multiple authorized employees. One package, one setup and one final test checklist.**

This is a separate full-source cloud version derived from the archived Phase 19 Dosely application and Phase 20 cloud core. It is NOT a patch over your working Mac project. Do not overwrite your old Dosely folder, delete your SQLite files, or connect the first deployment to a live pharmacy. Keep that installation as a fallback. This package starts with an empty cloud business catalogue and financial ledger. It does not import historical local transactions.

## What is included
- Existing Dosely interface, search, POS, cash/change, receipt printing, inventory, variants, expiry, stock alerts, returns/refunds, suppliers and spending, reconciliation, dashboards, reports, customers, employees and audit/permissions.
- One authorized workspace in Supabase PostgreSQL; atomic sales and refunds, expiry-aware stock selection, cash validation, protected backend API, and persisted checkout reference for retries.
- Supabase authentication and password recovery; owner-managed invitation codes and verified employee email; no public pharmacy signup.
- Resend-branded transaction emails and owner reports. Daily and weekly defaults are 23:30 GMT (Ghana); weekly default Sunday, configurable. Each report covers the period between cutoffs, so post-cutoff sales roll into the next report. Manual sends are queued.
- No email history page. Small temporary delivery records retained up to seven days for deduplication, retries and latest delivery status.
- Owner-only encrypted export, CSV export, scheduled encrypted backup in private storage, and a verified **staging-only** business-record restore plan with original workspace/account identities.
- No local server or Oracle VM required. Internet connection is required to commit a sale; do not collect payment or create a second sale while a checkout is awaiting confirmation.

## 1. Run all local checks once
On your Mac, unzip this into Downloads. In the normal VS Code terminal:
```sh
cd ~/Downloads/Dosely-Cloud
bash scripts/test-all.sh
```
Node.js 22 LTS (22.13 or newer) or newer compatible Node is required. This installs the package dependencies, runs backend tests and browser-component tests with synthetic fixtures, builds the frontend with synthetic configuration, and removes the test build. It does not modify any hosted project. The included logs show the checks completed in the build environment. Test results on your Mac are still needed.

## 2. Prepare a clean Supabase staging project
Use a new empty project called Dosely Cloud Test if you have a free project slot. If you instead use the prior staging **account-only** project with migrations 001–005 already applied, choose the existing-account setup file below. Never run either script against a live pharmacy or an already installed cloud business schema. If you need to retain live data, stop for a reviewed migration.
1. Supabase dashboard: create the project; save its database password in your password manager. Do not share it.
2. Authentication → Users: create the designated first owner using an email you control and a strong password, at least 15 characters. For the first owner only, as project administrator you may select Auto Confirm User. Verify that it is the correct email you control. An existing confirmed owner in the previous account-only project can be used instead.
3. Disable public signup in Authentication settings. Keep email/password sign-in. Employees will be enrolled by invitation through Dosely, not ordinary public signups. The admin link generation path must be verified against the live project.
4. In the extracted folder, open in VS Code. Make private copies of setup scripts:
```sh
mkdir -p setup/private
cp setup/01-fresh-cloud.sql setup/private/01-install.sql
cp setup/02-runtime-and-storage.sql setup/private/02-runtime.sql
cp setup/03-schedule.sql setup/private/03-schedule.sql
```
If using the old **account-only staging** project, substitute `setup/01-existing-account-project.sql` in the first copy command. Do not run both 01 files.
5. In private/01-install.sql, search for REPLACE_OWNER_EMAIL, REPLACE_PHARMACY_NAME and REPLACE_OWNER_FULL_NAME. Edit the three declaration values only (single quotes inside names must be doubled). Copy the entire completed file into your intended project's SQL Editor, check the project name, then Run once. It contains all the schema migrations and binds the pharmacy to the verified owner in a single transaction. If any query fails, stop, capture the non-secret error, and inspect the transaction before retrying. It will not delete test data or touch the local project.
6. Create a separate restricted database login. In your terminal run `openssl rand -hex 32` and save the resulting password privately. Replace the declaration REPLACE_RUNTIME_PASSWORD in private/02-runtime.sql with that password, then run the full file in SQL Editor. It also creates the private backup storage bucket. Never use the postgres admin password in the app. Do not store actual secret values in committed SQL, screenshots or saved queries. Remove sensitive saved query drafts if the dashboard retained them.

## 3. Configure Edge Functions and email (no always-on computer)
Get the exact Project URL, publishable key and **Transaction pooler** connection host from Supabase's Connect dialog. Keep the exact host; do not assume a region or cluster number. In the connection URI use `dosely_runtime.<project-ref>` as username and the runtime password, port 6543, database postgres. Postgres.js uses sequential queries, no prepared statements, TLS and a single transaction connection per worker. Actual pooler connectivity must be tested.

Create two separate random secrets by running `openssl rand -hex 32` twice. Label them JOB and BACKUP in your password manager. Keep a secure independent copy of the backup key, otherwise recovery of automatic snapshots is impossible.

Copy the server secret template:
```sh
cp setup/edge-secrets.env.example setup/private/edge-secrets.env
chmod 600 setup/private/edge-secrets.env
```
Fill it in with your real values. For DOSELY_PUBLIC_ORIGIN use the actual HTTPS Pages URL or app.dosely.dev once connected. Exact origin, no trailing slash. Optionally keep DOSELY_TEST_ORIGIN=http://localhost:5173 for the local test; remove it when finished. If your project uses a non-default server-side service key, set DOSELY_SERVICE_KEY in the private file; never put that key in the frontend. The default Supabase-injected service-role credential is used by Auth and Storage adapters only. Resend API key remains server-side. Use the sending domain you actually verified (reports@dosely.dev if dosely.dev is verified).

Install the Supabase CLI if you don't already have it:
```sh
brew install supabase/tap/supabase
supabase login
```
From the extracted Dosely-Cloud directory:
```sh
supabase link --project-ref YOUR_PROJECT_REF
supabase secrets set --env-file setup/private/edge-secrets.env
supabase functions deploy dosely-api --no-verify-jwt
supabase functions deploy dosely-jobs --no-verify-jwt
```
Check the target project in each CLI confirmation. The two functions disable gateway JWT verification intentionally: protected API operations independently validate the actual Supabase user token and membership on the server, employee signup checks an invitation, and jobs require the separate secret. Do not use a publishable key as the job secret. Never change this to a public unrestricted backend. Function source is already bundled; no Docker or local backend is needed for hosted use. The hosted Deno adapter has not been tested against your cloud account; if deployment or database connection fails, capture sanitized function logs, not secrets.

### Branded password recovery and confirmation emails
In Supabase Authentication → Email/SMTP settings, enable Custom SMTP:
- Host: smtp.resend.com
- Port: 465 (SSL; use 587 if the settings require STARTTLS)
- Username: resend
- Password: your Resend API key
- Sender email: reports@dosely.dev (only if your Resend domain is verified)
- Sender name: YOUR PHARMACY · Dosely (or just Dosely if the business name already starts with Dosely).

In Authentication → Email Templates, paste the matching HTML from auth-email-templates/ into each corresponding template. Set clear subjects, e.g. "Reset your Dosely password", "Verify your Dosely account". For a single pharmacy replace the workspace fallback in the templates with your real pharmacy name if the owner metadata does not contain it. Employee registration is sent separately through the Edge Function with the actual pharmacy name. Set Site URL to the exact HTTPS public origin, and add exact allowed redirect URLs /reset-password.html and /confirmed.html on that origin plus http://localhost:5173/reset-password.html while testing. Keep confirmation required for employee signup; do not disable verification. These are the only routes needed by this version.

## 4. Deploy the website (Cloudflare Pages)
Create a fresh private GitHub repository, e.g. dosely-cloud. Commit the extracted source folder (not your old local repo or business data). Before pushing, check `git status`: no real .env, setup/private, API key, database password, backup, dump, or SQLite file may be included. .gitignore is provided. Never push an edited SQL file containing secrets.
- Cloudflare Dashboard → Workers & Pages → Create application → Pages → Import existing Git repository.
- Select your private repository.
- Framework React/Vite; root directory `frontend`; build command `npm run build`; output directory `dist`.
- Add build variables `VITE_SUPABASE_URL` = the actual project URL and `VITE_SUPABASE_PUBLISHABLE_KEY` = actual publishable key. Set Node version 22 (current supported 22 LTS). Those two public values are the only credentials the browser needs.
- Deploy. The resulting pages.dev HTTPS address is your initial live staging URL. If it differs from DOSELY_PUBLIC_ORIGIN, update the Edge secret and Auth URL configuration to that actual origin before testing. Re-deploy the frontend whenever its build variables change.
- After staging passes, add Custom Domain `app.dosely.dev` in Pages and follow Cloudflare's DNS instructions for your current DNS provider. When active, update DOSELY_PUBLIC_ORIGIN and Auth URLs to https://app.dosely.dev. Keep existing Resend DNS records intact. Do not point a domain at an unknown address.

For local frontend tests against your staging Edge API before deployment:
```sh
cd frontend
cp .env.example .env.local
# Edit only the two public VITE_ values in .env.local
npm install
npm run dev
```
Open http://localhost:5173. This is still using the cloud database, not SQLite. Do not deploy the synthetic test build.

## 5. Schedule reports and backups
Enable Supabase Cron/pg_cron and pg_net (Integrations/Extensions). In setup/private/03-schedule.sql, set the actual Supabase Project URL and exactly the JOB secret used as DOSELY_JOB_SECRET. Run the completed SQL in the staging SQL Editor once. It stores the URL and secret in Vault and creates two jobs: report checks every minute and daily backup checks at minute 15 of each hour (only one backup per UTC day). The job itself is secret-protected. Review the Cron runs and Edge invocation logs; a Cron run succeeding in queuing an HTTP request does not prove delivery. Open Dosely as owner, go to Email & notifications, send test email and wait for the next scheduler tick. Once verified, enable daily and weekly, choose 23:30 both and Sunday weekly (or your chosen day), and save with your owner password. Check actual inbox and report totals. The default is paused until you enable it.

## 6. Single final test run
Use only dummy test inventory and separate confirmed owner/manager/staff accounts in the staging project. Do not enter real pharmacy/customer information. See FINAL-TEST-CHECKLIST.md. Do not wipe data with ad hoc DELETE/TRUNCATE; create a clean production project after testing, if available, and repeat the proven combined setup using the actual owner. Test-only staging records should remain separate; no data will be copied from the local app unless explicitly migrated. For an existing production project, plan a reviewed backup and migration, rather than blindly reinstalling.

## Backup and recovery
Manual Backups page creates an authenticated encrypted snapshot (AES-256-GCM; PBKDF2-SHA256 passphrase for portable copies). Automatic worker saves encrypted snapshots using the separate deployment key into private storage. A fresh successful backup triggers removal of files over 14 days old. Keep an independent encrypted copy outside this Supabase project; automatic same-provider snapshots alone cannot protect against project deletion. Backup size has an 8 MiB business-record limit, after which use a reviewed full administrator export. CSV is not a complete backup.
To verify a downloaded backup in Terminal on your Mac, from the package root:
```sh
read -s -p 'Backup passphrase: ' BACKUP_PASS; echo
printf '%s\n' "$BACKUP_PASS" | node scripts/verify-backup.cjs ~/Downloads/NAME.doselycloud
unset BACKUP_PASS
```
Run these in Bash (type bash if using zsh). An automatic snapshot uses the deployment hex key instead of a passphrase. For a private SQL restore plan add a second argument `setup/private/restore-private.sql` to the node command. This contains private business records; never commit, email or paste into a public service. It refuses an incorrect workspace or nonempty target and restores business records only into a staging clone with the original workspace and membership UUIDs already provisioned, same currency/settings. It does not recreate Supabase Auth users, passwords, email settings, or invitations; do not use it as a substitute for a full PostgreSQL/auth recovery strategy. Account identity recovery and off-site copies require administrator procedures. Test restoration and reconcile inventory and sales in isolated staging before any cutover. The script's SQL was tested on a local PostgreSQL-compatible engine, not on the hosted project.

## Cost, security and launch limits
The target is free-tier hosting for initial testing/pilot, not a promise of perpetual $0 or uninterrupted operation. Supabase Free has storage, compute and egress limits and may pause inactive projects; Resend and Cloudflare have their own quotas. Your domain has renewal costs. For real pharmacy operations, verify capacity, availability, privacy/security obligations, backups and payment fallback. Monitor Edge invocations and database sizes. Shared transaction locking prioritizes consistent stock over throughput and has not been load-tested on hosted PostgreSQL. An internet outage blocks new cloud checkouts; the pending checkout is retained for same-request retry after reconnection. A power outage at the pharmacy does not require the cloud infrastructure to be restarted.

## Verification and sources
Local tests and build results are included. No live Supabase, GitHub, Resend, DNS, Cloudflare or printer was modified or verified from this environment. The setup SQL was checked locally, but all provider configuration, runtime TLS/pooler behavior, real email delivery, concurrent devices, printing and cloud restoration need staging tests. Do not mark the app production-ready before those pass.
- Supabase / Postgres.js: https://supabase.com/docs/guides/database/postgres-js
- Supabase / Edge secrets: https://supabase.com/docs/guides/functions/secrets
- Supabase / Cron: https://supabase.com/docs/guides/functions/schedule-functions
- Supabase / redirects: https://supabase.com/docs/guides/auth/redirect-urls
- Supabase / pricing: https://supabase.com/pricing
- Cloudflare / build settings: https://developers.cloudflare.com/pages/configuration/build-configuration/
- Resend / SMTP: https://resend.com/docs/send-with-smtp
