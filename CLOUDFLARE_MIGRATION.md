# Cloudflare + GitHub Actions migration

This migration keeps the Telegram webhook on Cloudflare Workers and moves long-running scans to GitHub Actions. Upstash Redis remains the single persistent store; do not create a new database.

## Cloudflare Worker runtime bindings

These values must exist on the deployed Worker itself. They are NOT the same as Cloudflare Workers Builds → Settings → Build → Build variables and secrets. Build variables are available only while CI runs and are never passed into requests handled by the Worker.

Open Cloudflare → Workers & Pages → magnit-price-hunter → Settings → Variables and Secrets. Add the following runtime bindings, then use Deploy in that screen:

| Name | Type |
| --- | --- |
| TELEGRAM_BOT_TOKEN | Secret |
| TELEGRAM_WEBHOOK_SECRET | Secret |
| UPSTASH_REDIS_REST_URL | Variable |
| UPSTASH_REDIS_REST_TOKEN | Secret |
| ADMIN_TELEGRAM_USERNAME | Variable (optional) |

The Wrangler configuration sets keep_vars=true so a code deployment preserves dashboard-managed runtime variables. It also declares the three required secrets; Wrangler must refuse deployment if any of those secrets are absent. Do not put secret values in Git or paste them into chat.

Cloudflare Workers Builds settings for this repository:
- Root directory: repository root
- Build command: leave empty
- Deploy command: `npx wrangler deploy`

## GitHub Actions secrets

In GitHub → repository → Settings → Secrets and variables → Actions, create these repository secrets:
- BOT_CRON_SECRET — same value currently used as CRON_SECRET in Vercel
- TELEGRAM_BOT_TOKEN — same bot token as Cloudflare
- UPSTASH_REDIS_REST_URL — same Upstash REST URL
- UPSTASH_REDIS_REST_TOKEN — same Upstash REST token

Never put secret values in source files or commit them. The workflows validate that the required secrets exist before running.

## Background jobs

- `.github/workflows/cheap-queue.yml` drains queued cheap/profitable scans every 5 minutes by running the existing scan handler directly in Node on a GitHub Actions runner.
- `.github/workflows/daily-scan.yml` runs the daily scan at 03:00 UTC and supports manual dispatch.
- These jobs use the existing Upstash keys and existing scan logic. They no longer need the Vercel HTTP endpoints.

The storage module supports both Cloudflare Worker bindings (explicitly passed by the Worker) and Node's process.env (for GitHub Actions).

## Safe cutover sequence

1. Confirm runtime bindings in Workers & Pages → magnit-price-hunter → Settings → Variables and Secrets. Do not use the Build variables screen for these values.
2. Deploy the Worker with `npx wrangler deploy`; required secrets are validated by Wrangler.
3. Check `https://magnit-price-hunter.entinillifegroup.workers.dev/api/webhook`; a GET request should return `Magnit Hunter Cloudflare webhook ready`.
4. Run both GitHub Actions workflows manually and confirm they finish successfully.
5. Set Telegram's webhook URL to `https://magnit-price-hunter.entinillifegroup.workers.dev/api/webhook` with the same Telegram webhook secret.
6. Verify /start, /stores, adding a shop and one queued scan. Keep Vercel available as rollback until all checks pass.

No Upstash data migration is needed.
