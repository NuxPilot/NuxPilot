# Contributing

Thanks for helping with NuxPilot. It's in beta, so bug reports are as useful as code.

## Where to go

- **Something is broken:** [open a bug report](https://github.com/NuxPilot/NuxPilot/issues/new/choose).
- **A question or an idea:** start a [discussion](https://github.com/NuxPilot/NuxPilot/discussions).
- **A security problem:** don't open an issue. Report it privately, see [SECURITY.md](SECURITY.md).

Never post API keys, bot tokens, your setup token, or anything from your `.nuxpilot` folder.

## Changing the code

For anything bigger than a small fix, start a discussion first, so you don't spend time on something that won't fit.

You need Node.js 24 or newer, pnpm 10 and git.

```sh
git clone https://github.com/NuxPilot/NuxPilot.git
cd NuxPilot
pnpm install
cp workers/engine/.dev.vars.example workers/engine/.dev.vars
cp apps/web/.dev.vars.example apps/web/.dev.vars
pnpm --filter @nuxpilot/engine types
pnpm --filter @nuxpilot/engine build:types
pnpm --filter @nuxpilot/web types
```

Then, before you open a pull request:

```sh
pnpm lint
pnpm typecheck
pnpm test
```

None of these need a Cloudflare account. [docs/TESTING.md](docs/TESTING.md) explains the tests, including the browser tests, which also run on every pull request.

## Pull requests

- Branch from `master`, and keep each pull request to one change.
- Add a test for a bug you fix, where you can.
- If people who use NuxPilot will notice the change, add a line under `## Unreleased` in [CHANGELOG.md](CHANGELOG.md), in their words, and update the [user guide](docs/user/README.md) if it's now wrong.
- If you change stored data, read the rules in [docs/RELEASING.md](docs/RELEASING.md#rules-for-changes-to-stored-data) first.
- Pull requests are squashed into one commit when merged.

Your contribution is covered by the project's [MIT licence](LICENSE).
