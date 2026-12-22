# Cloudflare Workers migration (safe first stage)

This branch adds a Cloudflare Workers entry point for the Telegram webhook. It deliberately does not switch the Telegram webhook automatically and does not remove the existing Vercel deployment.

## Cloudflare build settings

- Build command: leave empty.
- Deploy command: `npx wrangler deploy`.
- Root directory: repository root.

The repository now includes `wrangler.jsonc` and `worker.js`, so Wrangler deploys a Worker rather than trying to publish a static site.

## Required Worker variables and secrets

Set these in Cloudflare Workers → magnit-price-hunter → Settings → Variables and Secrets:

- `TELEGRAM_BOT_TOKEN` (secret)
- `TELEGRAM_WEBHOOK_SECRET` (secret; use the same value as the current Telegram webhook secret)
- `UPSTASH_REDIS_REST_URL` (variable)
- `UPSTASH_REDIS_REST_TOKEN` (secret)
- `ADMIN_TELEGRAM_USERNAME` (variable, if configured in Vercel)

Use the existing Upstash database and values. Do not create a new Redis database: that preserves saved shops, allowed users, chats, queued scans and deduplication state.

## Important: do not switch Telegram yet

After Cloudflare reports **Ready**, test the public URL with:

- `https://<worker-name>.<account-subdomain>.workers.dev/api/webhook`

It should return `Magnit Hunter Cloudflare webhook ready`.

The current background scan endpoints and daily cron remain on Vercel in this first safe stage. The GitHub Actions cheap-queue workflow also continues calling Vercel. Do not delete Vercel variables or change Telegram's webhook until the Worker has its secrets configured and its webhook has been tested. A later stage can move the long-running scan jobs and daily schedule separately; they should not be run as one long Cloudflare Free Worker invocation.
