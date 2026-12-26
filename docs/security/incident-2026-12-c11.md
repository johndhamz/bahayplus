# Incident C-11: untracked local files uploaded with CLI deployments

**Status: OPEN.** The investigation of available evidence is complete. Closure still needs the items in §7, including the product owner's written acceptance of residual risk (`docs/expansion/13-independent-review-resolution.md` §6.2).

**Investigated:** 2026-12-26, read-only, through the Vercel API with the CLI's existing login. Nothing was deleted, rotated or changed.

**Legend:** **[V]** verified from evidence · **[A]** assumption · **[NV]** not verified.

## 1. Summary

- **No environment file and no credential was uploaded.** [V] None of the six deployments contains a `.env*` file other than the tracked `.env.example`.
- **The three October deployments did upload untracked local files:** Supabase CLI state and, in two of them, Playwright test recordings from local test runs.
- **What those files contain** [V]:
  - the staging Supabase project reference, organization ID and pooler host, with **no password**;
  - test recordings made against the **local** stack only (`127.0.0.1:54721`, `localhost:3100`);
  - two passwords, both of which are test constants already published in this public repository.
- **Who could read them:** [V] the files are not publicly reachable. Deployment URLs and the source view redirect to Vercel sign-in, and the Vercel team has one member.
- **Rotation:** the evidence does not show any exposed credential, so no rotation is required by the findings. A precautionary rotation is a product-owner choice (§6).
- **The three deployments made on 2026-12-26 are clean** [V]: every uploaded file is tracked at its commit.

## 2. Deployments reviewed

All deployments of the Vercel project `bahayplus-staging`. [V] The API lists six, with no further pages. All were CLI uploads to the production target.

| Deployment  | Created (UTC)    | Commit    | Source files | Not tracked at that commit |
| ----------- | ---------------- | --------- | ------------ | -------------------------- |
| `l4gkvylo6` | 2026-10-26 05:49 | `f83ecac` | 1,319        | **788**                    |
| `nhemu1qbb` | 2026-10-26 05:52 | `28e7519` | 1,319        | **788** (same files)       |
| `7m0ozrs92` | 2026-10-26 12:25 | `0208c14` | 554          | **13**                     |
| `53bxdb9vs` | 2026-12-25 16:24 | `f7d071b` | 554          | 0                          |
| `b7eai15oq` | 2026-12-25 16:27 | `f7d071b` | 554          | 0                          |
| `bmsbzw8z3` | 2026-12-25 17:38 | `a7528f0` | 564          | 0                          |

- **Method:** the file tree of each deployment (`GET /v6/deployments/{id}/files`, `src` branch) was compared with `git ls-tree -r` of its commit.
- **Manifests were available for all six.** No deployment was missing or deleted, as far as the API shows. [NV] Deployments deleted before this investigation would not appear.
- In every deployment two tracked files are absent from the upload (`.gitignore`, `supabase/.gitignore`). The CLI leaves them out.

## 3. Untracked files found

| Files                                                                                             | In deployments                        | Content [V]                                                                                                                       |
| ------------------------------------------------------------------------------------------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `supabase/.temp/*` (9 files)                                                                      | `l4gkvylo6`, `nhemu1qbb`, `7m0ozrs92` | CLI and service version strings; `project-ref`; `linked-project.json` (project ref, name, organization ID and slug); `pooler-url` |
| `supabase/.temp/pooler-url`                                                                       | same                                  | `postgresql://postgres.<ref>@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres`. **No password**                             |
| `supabase/.branches/_current_branch`                                                              | same                                  | `main`                                                                                                                            |
| `apps/web/next-env.d.ts`, `apps/web/tsconfig.tsbuildinfo`                                         | same                                  | Generated build files                                                                                                             |
| `test-results/.last-run.json`                                                                     | `7m0ozrs92`                           | Test run status                                                                                                                   |
| `test-results/**` (775 files: 682 JPEG frames, 10 PNG, 9 `trace.zip`, traces, cached page assets) | `l4gkvylo6`, `nhemu1qbb`              | Playwright recordings of failed local E2E runs                                                                                    |

**Inspection of the test recordings** (downloaded from `l4gkvylo6`; `nhemu1qbb` has the identical file list):

- 253 text parts scanned (network logs, traces, error contexts, the contents of the 9 `trace.zip` archives), about 20 MB.
- **Hosts contacted:** only `127.0.0.1:54721` and `localhost:3100`. No request went to the staging or any hosted Supabase project.
- **Tokens:** no JWT-like token, no `Authorization` header, no Supabase secret or publishable key.
- **Passwords:** two distinct values. Both are test constants in tracked files of this public repository (`supabase/seed.sql` and `tests/e2e/support/auth.ts`; `tests/e2e/auth.spec.ts`).
- The screenshots are of the local test stack. [A] They show local seed and test data only; they were not reviewed frame by frame.

## 4. What was not uploaded

- [V] `apps/web/.env.local` and every other `.env*` file except `.env.example`. So no local secret reached Vercel, and no local value could have been read by a Vercel build.
- [V] `.vercel/`, `node_modules/`, `.next/`, key or certificate files, `tests/e2e/.auth`.

This withdraws the earlier concern (doc 12 §6.2 step 4) that builds might have taken `EMAIL_FROM`, `MAILPIT_URL`, `PAYMENTS_PROVIDER` or `PAYMENTS_WEBHOOK_SECRET` from a local env file.

## 5. Access to the uploaded files

- [V] The three October deployment URLs redirect to Vercel sign-in for every path tested (`/`, `/supabase/.temp/pooler-url`, `/test-results/.last-run.json`). The project has Vercel Authentication on all deployment URLs except custom domains.
- [V] `/_src` and `/_logs` redirect to the Vercel dashboard. The project's public-source setting is not enabled.
- [V] The stable address `bahayplus-staging.vercel.app` returns 404 for those paths: uploaded source files are not served by the app.
- [V] The Vercel team has one member, the owner.
- So the files were readable by the account owner and by Vercel as the processor.

## 6. Credential assessment

| Item                                    | Exposed in uploads? | Assessment                                                              |
| --------------------------------------- | ------------------- | ----------------------------------------------------------------------- |
| Staging Supabase secret key             | No [V]              | No rotation required by the evidence                                    |
| `JOB_RUNNER_SECRET`, `CRON_SECRET`      | No [V]              | No rotation required by the evidence                                    |
| `PAYMENTS_WEBHOOK_SECRET` (local value) | No [V]              | Not set on Vercel; local only                                           |
| Staging database password               | No [V]              | The pooler URL has no password                                          |
| Staging project ref and pooler host     | Yes                 | Not secret: the project ref is in the public `NEXT_PUBLIC_SUPABASE_URL` |
| Supabase organization ID and slug       | Yes                 | Identifier only; low sensitivity                                        |
| Test passwords                          | Yes                 | Already public in the repository. **See the separate question in §8**   |

## 7. Open items before closure

1. ✅ **October deployments removed.** On the product owner's instruction, `l4gkvylo6`, `nhemu1qbb` and `7m0ozrs92` were deleted on 2026-12-26 after the evidence was captured (§9). [V] The project now lists only the three clean December deployments, and staging stayed healthy on `a7528f0`. The rollback target is `b7eai15oq`.
2. **Log review: not done.**
   - Vercel runtime and access logs for October are outside the retention window. [NV]
   - Supabase API and auth logs for the staging project need dashboard access, which this investigation did not have.
   - Given §3 to §5 there is no specific credential to search for, so the gap is recorded as residual uncertainty.
3. **Rotation decision.** Not required by the evidence. Decide whether to rotate the staging secret key, `JOB_RUNNER_SECRET` and `CRON_SECRET` anyway as a precaution.
4. **Remediation verified** [V]: the pre-upload preflight, `.vercelignore`, the CI secret scan and the build identity gate are merged (`aa2392c`), and were shown to fail on a seeded nested env file. Deployment `bmsbzw8z3` went through the preflight.
5. **Written acceptance of residual risk** by the product owner.

## 8. Related question, outside C-11

The repository is public and contains the E2E demo password and seed accounts. [V] The Supabase seed runs only on a local `db reset` (`supabase/config.toml`). [NV] Whether any account on the **staging** project uses that password has not been checked. If one does, it is exposed by the repository itself, whatever the outcome of this incident.

## 9. Evidence

Kept outside the repository at `~/dev/c11-evidence-2026-12-26/` with SHA-256 sums: the deployment list, the six file manifests, the list of untracked paths and the project settings snapshot. Downloaded file contents were inspected in a temporary folder and not kept.

## 10. Corrections to earlier documents

- Doc 11 §4.2 and doc 12 §6.1 said deployments "may have uploaded `.env.local`". [V] They did not.
- Doc 12 §6.2 and doc 13 assumed the Hobby plan. [V] The Vercel team is on the **Pro** plan. That affects PO-10 (per-minute cron is available) and the log-retention assumption.
