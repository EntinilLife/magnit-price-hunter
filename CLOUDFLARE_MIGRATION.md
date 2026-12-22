# Cloudflare + GitHub Actions migration

This migration keeps the Telegram webhook on Cloudflare Workers and moves long-running scans to GitHub Actions. Upstash Redis remains the single persistent store; do not create a new database.

## Cloudflare Worker

Cloudflare build settings:
- Root directory: repository root
- Build command: leave empty
- Deploy command: `npx wrangler deploy`

Worker variables/secrets (Cloudflare → Workers & Pages → magnit-price-hunter → Settings → Variables and Secrets):
- `TELEGRAM_BOT_TOKEN` — secret
- `TELEGRAM_WEBHOOK_SECRET` — secret (same value as the current Telegram webhook secret)
- `UPSTASH_REDIS_REST_URL` — variable
- `UPSTASH_REDIS_REST_TOKEN` — secret
- `ADMIN_TELEGRAM_USERNAME` — variable, if admin username is configured

## GitHub Actions secrets

In GitHub → repository → Settings → Secrets and variables → Actions, create these repository secrets:
- `BOT_CRON_SECRET` — same value currently used as `CRON_SECRET` in Vercel
- `TELEGRAM_BOT_TOKEN` — same bot token as Cloudflare/Vercel
- `UPSTASH_REDIS_REST_URL` — same Upstash REST URL
- `UPSTASH_REDIS_REST_TOKEN` — same Upstash REST token

Never put secret values in source files or commit them. The workflows validate that the required secrets exist before running.

## Background jobs

- `.github/workflows/cheap-queue.yml` drains queued cheap/profitable scans every 5 minutes by running the existing scan handler directly in Node on a GitHub Actions runner.
- `.github/workflows/daily-scan.yml` runs the daily scan at 03:00 UTC and supports manual dispatch.
- These jobs use the existing Upstash keys and existing scan logic. They no longer need the Vercel HTTP endpoints.

After confirming the GitHub Actions secrets are configured and both workflows can be run manually, disable the Vercel cron in `vercel.json` or remove the old Vercel project. Keep Vercel available until cutover is verified.

## Safe cutover sequence

1. Merge this PR and let Cloudflare deploy the Worker.
2. Add the Cloudflare variables/secrets and GitHub Actions secrets listed above.
3. Check the Worker URL `https://<worker-name>.<account-subdomain>.workers.dev/api/webhook`; a GET request should return `Magnit Hunter Cloudflare webhook ready`.
4. Run both GitHub Actions workflows manually and confirm they finish successfully.
5. Only then change Telegram's webhook URL to `https://<worker-name>.<account-subdomain>.workers.dev/api/webhook` with the same Telegram webhook secret.
6. Verify `/start`, `/stores`, adding a shop and one queued scan. Keep Vercel as rollback until all checks pass.

The Telegram webhook is not switched automatically by this code. No Upstash data migration is needed.
