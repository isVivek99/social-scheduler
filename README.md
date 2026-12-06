# Social Scheduler

[![CI](https://github.com/isVivek99/social-scheduler/actions/workflows/ci.yml/badge.svg)](https://github.com/isVivek99/social-scheduler/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE) ![Cloudflare Workers](https://img.shields.io/badge/runs%20on-Cloudflare%20Workers-F38020)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/isVivek99/social-scheduler)

**Self-hosted reel scheduler: post once, publish to Instagram, Facebook and YouTube Shorts from your own free Cloudflare account.**

![Dashboard: schedule form, upcoming posts and calendar](docs/dashboard.png)

A single-owner reel scheduler that runs on Cloudflare (Worker, D1, R2). Upload a vertical video once, pick the destinations and a time, and it publishes to:

- Instagram Reels (two accounts)
- Facebook Page Reels (two Pages)
- YouTube Shorts

It also has optional comment-to-DM auto-replies for Instagram: someone comments a keyword, gets a public reply and a DM with your link, optionally only after they follow you.

The dashboard sits behind Cloudflare Access, so only you can open it. There is no multi-user support.

## Why this exists

Tools like Buffer and Later charge per account and keep your tokens. This runs in your own Cloudflare account, costs close to nothing on the free tier, publishes full-size video, and adds comment-to-DM replies on Instagram.

## How it works

![Architecture: dashboard, Worker, storage, cron publisher and the three platforms](docs/architecture.svg)

Full explanation with a worked example: [docs/backend-architecture.html](docs/backend-architecture.html) (download and open in a browser).

- `src/worker.js`: HTTP API, Access sign-in check, uploads to R2, the Instagram webhook.
- `src/publish.js`: one adapter per platform. A cron runs every minute and moves each delivery through its stages (`queued`, `uploading`, `processing`, `published`).
- `src/autodm.js`: webhook verification, keyword matching, the DM queue (3 per minute) and the follow check.
- `ui/`: the React dashboard. It builds into `public/`, which the Worker serves.
- `migrations/`: D1 schema. `scripts/schedule.mjs`: command-line scheduling.

## What you need

- Node 22.13 or newer and pnpm
- A Cloudflare account (free plan works) with a domain or a `workers.dev` address
- For Instagram and Facebook: an Instagram professional account linked to a Facebook Page, and a Meta developer app
- For YouTube: a Google Cloud project

You only need the platforms you plan to use.

## 1. Try it locally

```sh
pnpm install
pnpm db:local
pnpm dev
```

Open the address Wrangler prints. Local mode uses a local database and storage and never publishes anything. `pnpm check` runs the type check and tests.

## 2. Set up Cloudflare

1. Create the database and note its ID: `pnpm exec wrangler d1 create social-scheduler`
2. Create the bucket: `pnpm exec wrangler r2 bucket create social-scheduler-media`
3. In the R2 dashboard, turn on a public `r2.dev` address (or attach a custom domain) for that bucket. Instagram downloads the video from this address, so it must be public HTTPS.
4. Edit `wrangler.jsonc` (or a git-ignored copy named `wrangler.local.jsonc`, which the scripts use when present): add `"database_id"` to the DB binding and set `MEDIA_BASE_URL`.
5. Apply the schema: `pnpm exec wrangler d1 migrations apply DB --remote`

## 3. Protect the dashboard with Cloudflare Access

1. In Cloudflare Zero Trust, add a self-hosted application for your Worker address with an Allow policy for your email.
2. Copy the application's Audience tag into `ACCESS_AUD` and your team address (`https://<team>.cloudflareaccess.com`) into `ACCESS_ISSUER` in `wrangler.jsonc`.
3. Only if you use auto-DM: add a Bypass policy for the paths `/webhook/instagram` and `/privacy`. Meta's servers must reach them without signing in. The Worker still verifies Meta's request signature.

## 4. Deploy

```sh
pnpm run deploy
```

Use `pnpm run deploy`. Plain `pnpm deploy` is a different, built-in pnpm command. Set secrets with `pnpm exec wrangler secret put NAME` (it prompts, so nothing lands in your shell history). Never put tokens in `wrangler.jsonc` or commit them.

## 5. Connect platforms

### Instagram and Facebook

1. Link the Instagram professional account to your Facebook Page.
2. Create a Meta app at developers.facebook.com. Add the Facebook Login and Instagram use cases.
3. Get a long-lived Page access token for the Page, with permission to post and to publish Instagram content. A token from a system user in Business Settings never expires and is the easiest to keep running.
4. Set the variables in `wrangler.jsonc`: `FACEBOOK_PAGE_ID`, `INSTAGRAM_ID` (the Instagram account ID, not the username).
5. Set the secret: `META_PAGE_TOKEN`.

Second account (optional): set `INSTAGRAM_ID2` and `FACEBOOK_PAGE_ID2` in `wrangler.jsonc` and the secret `META_PAGE_TOKEN2` (a Page token for the second Page). The dashboard then shows an account switcher. Change the labels in `ui/src/components/AccountMenu.tsx` and `ui/src/lib/api.ts` to your own account names.

### YouTube

1. In Google Cloud, enable YouTube Data API v3 and set up the OAuth consent screen. Publish it to production, or refresh tokens expire after 7 days.
2. Create an OAuth client (web). Authorize your channel with offline access for the scopes `youtube.upload` and `youtube.readonly` (the OAuth Playground works).
3. Set the secrets: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `YOUTUBE_REFRESH_TOKEN`.

Note: videos from a new, unverified Google project may be locked to private by YouTube. Check your first scheduled upload.

### Comment-to-DM auto-reply (optional)

1. Set the secrets `META_APP_SECRET`, `META_WEBHOOK_TOKEN` (any long random string you choose) and `META_IG_USER_TOKEN` (a system-user token for the same Meta app, used for replies and DMs).
2. In the Meta app, add the webhook callback `https://<your-worker>/webhook/instagram` with your `META_WEBHOOK_TOKEN` as the verify token, and subscribe to `comments`. The app must be in Live mode.
3. When you schedule a post, fill in the auto-DM box: keyword, public reply, DM text and link.
4. Edit `ui/public/privacy.html` for your own name and contact. Meta needs a privacy policy URL (`/privacy`).

Limit: with Standard Access, button taps only reach people who have a role on your Meta app. The "follow first" gate for the public needs Meta App Review (Advanced Access). Without it, send the link in the first message.

## Local secrets

Copy `.dev.vars.example` to `.dev.vars` for local runs. Deployed secrets go in with `wrangler secret put`.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md). Licensed under [MIT](LICENSE).

## Scheduling

Use the dashboard, or the command line:

```sh
node scripts/schedule.mjs --video reel.mp4 --cover cover.jpg --post-file post.txt \
  --when 2026-12-05T19:00:00+05:30 --platforms instagram,facebook,youtube [--dry]
```

Posts go out on the first minute after the scheduled time. YouTube uploads early and sets a publish time. A delivery is `published` once the platform confirms. The video is deleted from R2 after every destination has published. Failed posts keep their media so you can look into them.

## Limits

- Video up to 4 GiB (MP4 or MOV), uploaded in 16 MiB parts. Cover is a JPEG or PNG up to 2 MiB.
- Each platform has its own length and format rules.
- Single user. Not built for teams.

Docs: [Instagram publishing](https://developers.facebook.com/docs/instagram-platform/content-publishing/) · [Facebook Reels](https://developers.facebook.com/docs/graph-api/reference/page/video_reels/) · [YouTube resumable upload](https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol) · [Cloudflare Access JWT](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/)
