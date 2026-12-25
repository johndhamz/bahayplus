# Staging deployment and production release

## One-time setup

1. **Supabase:** create two projects in the Singapore region, `bahayplus-staging` and `bahayplus-prod`. Enable PITR on production (Pro plan). Configure Auth URLs and SMTP (see [environment variables](./environment-variables.md)).
2. **Vercel:** import the repository and set **Root Directory = `apps/web`**. `apps/web/vercel.json` installs and builds from the monorepo root and pins the `sin1` region (close to the Supabase Singapore database).
3. **Environments:** Preview deployments use the staging Supabase project; Production uses the production project. Set the variables per environment.
4. **Crons:** `vercel.json` schedules `/api/internal/jobs/deliver` every minute (notification delivery and reminders) and `/api/internal/jobs/daily-bills` daily at 00:20 PHT as a fallback to pg_cron. Per-minute crons need a Vercel Pro plan. On Hobby, use pg_cron + pg_net to call the deliver endpoint with `JOB_RUNNER_SECRET`, or accept daily delivery.
5. **Domains:** add `bahayplus.ph` to the production project and `staging.bahayplus.ph` to the staging branch. HSTS is sent by the app.

## Staging deployment (every merge to `main`)

1. CI must be green: format, lint, typecheck, unit, production build, pgTAP, integration and security, and the E2E suite.
2. Apply migrations to staging: `npx supabase link --project-ref <staging>` then `npx supabase db push`.
3. The Vercel preview or staging deployment builds automatically. Check `https://staging…/api/health` for `{"status":"ok"}`.
4. Manual smoke on a mid-range Android phone over mobile data: sign up, create a household, add a property and a bill, browse providers, book, open the calendar, switch to the provider portal and confirm the booking, then install the PWA.

## Deploying safely

These checks exist because deployments made from a working folder upload **every file in it**, including untracked local files. Design: `docs/expansion/13-independent-review-resolution.md` §6.

**Preferred:** connect the Vercel project to GitHub, so each deployment is built from tracked files at a commit.

**If you deploy with the Vercel CLI,** always deploy from a fresh clone and run the preflight first:

```sh
git clone https://github.com/johndhamz/bahayplus.git deploy && cd deploy
git checkout <commit>
cp -R <path-to>/.vercel .            # the project link only
npm run deploy:preflight              # must print "Preflight passed."
vercel deploy --prod
npm run deploy:preflight -- --verify https://<deployment-url>
```

`npm run deploy:preflight` needs [gitleaks](https://github.com/gitleaks/gitleaks) (`brew install gitleaks`) and stops the deploy unless all of these hold:

1. The folder is a clean checkout: nothing modified, untracked or ignored except `.vercel/`.
2. The commit is on a remote branch.
3. Every file is tracked by git, and none matches the deny-list (`apps/web/lib/build/deploy-manifest.ts`): environment files at any depth, key and certificate files, Supabase CLI state, test output, build output.
4. The secret scan finds nothing.

The `--verify` form checks that the live `/api/health` reports the commit you deployed.

Further layers:

- **`.vercelignore`** excludes the same files from any upload. It is a backstop, not the main control.
- **CI** scans the full git history for secrets on every push and pull request (`.gitleaks.toml` holds the allowances).
- **Build identity:** a `staging` or `production` build fails unless it has a full commit SHA (`VERCEL_GIT_COMMIT_SHA`, or `APP_COMMIT_SHA` outside Vercel). `/api/health` reports `build.commit`, `build.builtAt`, `build.environment` and `build.release`.

## Production release

Use the [production checklist](./production-checklist.md). Releases are promotions of a staging-verified commit:

1. Apply the same migrations to production (`db push --dry-run`, then `db push`).
2. Promote the verified deployment in Vercel ("Promote to Production"), or merge to the production branch.
3. Verify `/api/health`, sign in, and watch error rates for 30 minutes (see [monitoring](./monitoring-and-alerting.md)).
