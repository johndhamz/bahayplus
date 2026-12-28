# Staging deployment and production release

## One-time setup

1. **Supabase:** create two projects in the Singapore region, `bahayplus-staging` and `bahayplus-prod`. Enable PITR on production (Pro plan). Configure Auth URLs and SMTP (see [environment variables](./environment-variables.md)).
2. **Vercel:** import the repository (or run `vercel git connect` in a linked checkout) and set **Root Directory = `apps/web`**. `apps/web/vercel.json` installs and builds from the monorepo root and pins the `sin1` region (close to the Supabase Singapore database).
3. **Environments:** Preview deployments use the staging Supabase project; Production uses the production project. Set the variables per environment.
4. **Crons:** `vercel.json` schedules `/api/internal/jobs/deliver` every minute (notification delivery and reminders) and `/api/internal/jobs/daily-bills` daily at 00:20 PHT as a fallback to pg_cron. Per-minute crons need a Vercel Pro plan. On Hobby, use pg_cron + pg_net to call the deliver endpoint with `JOB_RUNNER_SECRET`, or accept daily delivery.
5. **Domains:** add `bahayplus.ph` to the production project and `staging.bahayplus.ph` to the staging branch. HSTS is sent by the app.

## Staging deployment (every merge to `main`)

The Vercel project `bahayplus-staging` is connected to `johndhamz/bahayplus`. A push to `main` builds and deploys staging from the tracked files at that commit. No one runs a deploy command.

1. CI must be green on the pull request before merging: format, lint, typecheck, unit, production build, pgTAP, integration and security, and the E2E suite. GitHub enforces this: `main` is a protected branch that requires the four CI checks (format/lint/typecheck/unit, migrations/pgTAP/integration/E2E, production build, secret scan) to pass on a branch that is up to date with `main`. The rule applies to administrators too, and direct pushes, force pushes and deletion of `main` are blocked. Vercel itself still does not wait for the CI run on `main` after the merge. If a check is renamed in `.github/workflows/ci.yml`, update the required checks in the repository's branch protection settings or merges will be blocked.
2. Merge. Vercel deploys the merge commit.
3. Migrations are still applied by hand: `npx supabase db push --dry-run`, then `npx supabase db push`. The pull request says which goes first. If the app needs the new schema, apply the migration before merging; if the old app would break on the new schema, merge first and apply it once the deployment is live.
4. Check `https://bahayplus-staging.vercel.app/api/health`: `status` is `ok` and `build.commit` is the merge commit. `npm run deploy:preflight -- --verify https://bahayplus-staging.vercel.app` does the same check against your local `HEAD`.
5. Manual smoke on a mid-range Android phone over mobile data: sign up, create a household, add a property and a bill, browse providers, book, open the calendar, switch to the provider portal and confirm the booking, then install the PWA.

**Only `main` deploys.** `apps/web/vercel.json` turns off deployments for every other branch (`git.deploymentEnabled`, with `ignoreCommand` as a backstop), so pull requests get no preview deployment. The reason: the Preview environment holds the staging service key and points at the staging database, and this repository is public. Vercel's fork protection is also on. To allow previews later, give Preview its own database and keys first, then remove those two settings.

**Rolling back:** in Vercel, open the last good deployment and choose "Promote to Production" (or `vercel rollback <deployment-url>`). Then revert the commit on `main`, or the next merge will redeploy it.

## Deploying safely

These checks exist because deployments made from a working folder upload **every file in it**, including untracked local files. Design: `docs/expansion/13-independent-review-resolution.md` §6.

**Normal path:** the project is connected to GitHub (see above), so each deployment is built from tracked files at a commit and nothing from a working folder is uploaded.

**If you must deploy with the Vercel CLI** (for example, GitHub or the connection is down), always deploy from a fresh clone and run the preflight first:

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
