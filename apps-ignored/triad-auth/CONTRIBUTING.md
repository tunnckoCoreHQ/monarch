# Contributing

Triad is a Better Auth OAuth/OIDC server on Cloudflare Workers, D1, and Astro. This file describes the whole flow from a local change to production.

## Environments

| Mode | Worker | D1 | Origin | Deployed by |
| --- | --- | --- | --- | --- |
| `nightly` | `triad-auth-nightly` | `triad-auth-nightly` | `https://nightly.triad-auth.wgw.lol` | `deploy-nightly`, after every `master` push that touches the app |
| `production` | `triad-auth` | `triad-auth` | `https://triad-auth.wgw.lol` | `deploy-prod`, started by hand |

`master` is the default branch. Every pull request targets it. Nothing deploys from a pull request or from any other branch.

Both Workers are described by one `cloudflare.config.ts`, the typed config of the Cloudflare CLI `cf` (beta). The config is a function of the mode: `--mode nightly` selects `triad-auth-nightly`, and every other mode, including the default `production`, selects `triad-auth`. The two Workers share nothing. Each has its own D1 database, its own secrets, and its own `AUTH_ORIGIN`.

## Local development

```sh
pnpm install --frozen-lockfile
cp .env.example .env
pnpm run db:migrate:local
AUTH_ORIGIN=http://localhost:4321 pnpm run dev
```

Fill `.env` with local values. `AUTH_ORIGIN` must match the local URL, or every sign-in fails; without it the local Worker uses its production origin. `pnpm run dev` runs `cf dev`, which runs `astro dev` through the Cloudflare Vite plugin: it serves the Worker from `src/index.ts` with the secrets from `.env` and local D1 storage in `.cloudflare/state/`. `db:migrate:local` applies the migrations to that same storage; the `cf` beta keeps running after it prints the result, so stop it with Ctrl-C.

## Making a change

1. Branch from `master`.
2. Make the change. For a schema change, run `pnpm run db:generate`: the Better Auth CLI rewrites the Drizzle schema in `src/better-auth/drizzle-schema.ts` from the auth configuration, and `drizzle-kit generate` writes the next numbered file in `migrations/`. Never edit `migrations/0000_initial.sql` or any migration already applied. Query the database through Drizzle with `triadDatabase(env.DB)` from `src/better-auth/database.ts`, never with raw SQL. Tests that touch the database call `createTestDatabase()` from `test/database.ts`, which starts an empty local D1 database in Miniflare and applies the migrations.
3. Run the checks in this order and restart from the first after any fix:

   ```sh
   turbo run check --filter=triad-auth
   turbo run test --filter=triad-auth
   turbo run build --filter=triad-auth
   ```

4. Open a pull request into `master`. The RWX `ci` run checks and tests the affected packages. Nothing deploys from a pull request. Enable auto-merge with `gh pr merge --auto --squash`; GitHub merges once the required checks pass, one approval is in, and review threads are resolved.
5. Squash-merge. Triad deploys from [`tunnckoCoreHQ/triad-auth`](https://github.com/tunnckoCoreHQ/triad-auth), so a merge here deploys nothing.

Every page footer shows a `BUILD <sha>` link with the commit the running Worker was built from.

## Build scripts

| Script           | What it does                                                 |
| ---------------- | ------------------------------------------------------------ |
| `pnpm run build` | `cf build`: bundles `src/index.ts` and prerenders every page |

## Secrets

Each Worker needs the same twelve secret names. They are set on the Worker and persist across deploys; the deploy scripts never touch them. The first four differ per Worker. The eight provider values are shared by both Workers, because one OAuth app per provider registers both callback origins. Set or rotate one with `npx wrangler secret put <NAME> --name <worker>`; `cf` cannot set a single secret yet.

| Name | Value |
| --- | --- |
| `BETTER_AUTH_SECRET` | 32 random bytes, base64url |
| `IDENTIFIER_SECRET` | 32 random bytes, base64url, distinct from the others |
| `RATE_LIMIT_SECRET` | 32 random bytes, base64url, distinct from the others |
| `ENCRYPTION_SECRETS` | `{"active":"k1","secrets":{"k1":"<43-char base64url of 32 random bytes>"}}` |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | From the Google Cloud console |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | From the GitHub OAuth app |
| `TWITTER_CLIENT_ID`, `TWITTER_CLIENT_SECRET` | From the X developer portal |
| `AGENTID_CLIENT_ID`, `AGENTID_CLIENT_SECRET` | From a registered application in the AgentID console |

Generate random values with `openssl rand -base64 32 | tr '+/' '-_' | tr -d '='`. Never reuse one of the first four values between the two Workers. Better Auth owns ES256 signing and JWKS persistence, so there is no signing secret.

Register the callback URI `/api/auth/callback/<provider>` on both origins with each provider.

## First-time setup

Done once per Cloudflare account. Skip this if both Workers already exist.

Out of scope for now: these docs assume both Workers, both D1 databases, the routes, and the secrets already exist.

No secrets live in GitHub. RWX runs the checks and the deploys.
