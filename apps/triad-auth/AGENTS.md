# Project rules

- always read `~/skills/instructions.md` - it contains everything
- Take decisions and rules from `docs/adr/`, `CONTEXT.md`, and the code. The `docs/superpowers/` folder is an archive of old plans and progress. Do not read it or cite it unless the user asks.

## Verification

Before a PR, run these sequentially and restart from the first command after any fix:

1. `turbo run check --filter=triad-auth` - monorepo root
2. `turbo run test --filter=triad-auth`
3. `turbo run build --filter=triad-auth`

## Branches and environments

- `master` is the default branch. Pull requests merge into `master`.
- Triad deploys from [`tunnckoCoreHQ/triad-auth`](https://github.com/tunnckoCoreHQ/triad-auth). Nothing in Monarch deploys it.
- Each Worker has its own D1 database and its own secrets. See `CONTRIBUTING.md`.
