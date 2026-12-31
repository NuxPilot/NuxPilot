# Releasing

People update with one command, and may skip versions. So **every release must update any earlier one with no step by hand**.

## Make a release

1. Write what changed under `## Unreleased` in `CHANGELOG.md`, for the people who use NuxPilot. (Do this with each change, not at the end.)
2. `pnpm release 0.9.0` checks the migrations, sets the version, dates the changelog section and records the migrations in `scripts/released.json`.
3. Commit it on a branch such as `v0.9.0-release` (not `release/…`, which clashes with the `release` branch), open a pull request and merge it once CI passes. `master` doesn't take direct pushes.
4. On the updated `master`, wait for CI to pass there too. Then `git tag v0.9.0` and `git push origin v0.9.0`. A pushed version tag can't be moved or deleted.

`.github/workflows/release.yml` checks the tag again and publishes the release with `latest.json`, the file "Update available" reads. While the repository is private nobody can fetch that file, and the app treats that as "nothing newer".

Version numbers: the last number for fixes, the middle one for new features. Everything below 1.0.0 is the beta, and the release title says so. When 1.0.0 comes, take the beta notes out of `README.md` and `docs/user/README.md`.

The workflow then moves the `release` branch to the new version. New installs clone that branch and Docker installs pull it, so nobody gets unreleased code from `master`. Never push to `release` yourself.

## Rules for changes to stored data

`scripts/lib/release.test.mjs` fails when the first three are broken.

- **A released migration never changes.** Add a new one after it, for the database (`pnpm db:generate`) and for Durable Objects (`migrations` in `workers/engine/wrangler.jsonc`).
- **Renaming a Durable Object class** needs a new migration with `renamed_classes`.
- **Never delete a Durable Object class.** It deletes every owner's data.
- **The database is updated before the Workers**, so the old version runs on the new tables for a minute. Add tables and columns freely (a new column needs a default or must allow null). To remove or rename one, stop using it in one release and remove it in a later one.
- **Tables inside the hub** (`this.sql`) are made with `CREATE TABLE IF NOT EXISTS`. A new column needs an `ALTER TABLE` that runs only when it's missing: see `chat_meta` in `workers/engine/src/agents/hub.ts`.
- **New secrets** go in `SECRETS` in `scripts/lib/install.mjs`. `deploy` and `update` don't make secrets, only `setup` does, so code must work without a new one, or `deploy` must learn to make it.

The Docker workflow installs the last release, signs up, updates to the new code on the same data and checks that the owner is still signed in.
