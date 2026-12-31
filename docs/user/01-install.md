# Install NuxPilot

NuxPilot runs on your own Cloudflare account. You install it once from a computer, and after that you use it from any browser or phone.

Prefer your own hardware? See [Run NuxPilot in Docker](22-docker.md) (beta).

## What you need

- A **Cloudflare account** on the **Workers Paid plan** ($5 a month). NuxPilot needs features that aren't on the free plan: Durable Objects with SQLite, Workflows, Dynamic Workers, Browser Run, and higher limits.
- A computer with **Node.js 24 or newer**, **pnpm 10** and **git**.

Optional:
- A **domain on Cloudflare**, for your own web address, or if you want Pilot to have an email address.
- An API key from **DeepSeek, Anthropic, OpenAI or Google**, if you want a stronger model than the free Cloudflare ones. See [Models](04-models.md).

## Steps

### 1. Get the code

```sh
git clone -b release https://github.com/NuxPilot/NuxPilot.git
cd NuxPilot
```

`-b release` gets the latest release. Without it you get the newest code, which may not be finished.

### 2. Run setup

```sh
pnpm nuxpilot setup
```

Setup takes a few minutes, most of it downloading and building. It does the rest:
1. Opens your browser to sign in to Cloudflare. Press **Allow**. If this computer is already signed in, it skips this. It then shows which account it's using.
2. Asks whether to use your own domain. Press Enter for a free `workers.dev` address.
3. Creates the database (`nuxpilot-db`) and the file storage (`nuxpilot-files`).
4. Makes the secrets.
5. Builds NuxPilot and deploys its two Workers: `nuxpilot-web`, which you open in the browser, and `nuxpilot-engine`, which has no public address on purpose.

If it stops partway, for example because R2 isn't turned on yet in your account, fix what it says and run it again. It carries on where it stopped and never replaces a secret you already have.

At the end it shows your web address, a **setup token**, and `CREDENTIALS_KEY_V1`.

> **Keep a copy of `CREDENTIALS_KEY_V1` somewhere safe**, such as a password manager. It encrypts your API keys, bot tokens and connector sign-ins. If it's lost, you have to enter them all again. Your chats, memory and files are not affected.

### 3. Create your owner account

Open the address with the setup token to hand, and go on to [First steps](02-first-steps.md).

If the page isn't found, wait a minute and refresh. A new address can take a few minutes to work everywhere.

## The .nuxpilot folder

Setup keeps this install's details in a folder called `.nuxpilot`, inside the NuxPilot folder:
- `settings.json`: your Cloudflare account, database id, domain and web address.
- `secrets.json`: the secrets it made.

It's never part of the code, so updates don't touch it. Don't share it. If you move to another computer, copy it across, or run `pnpm nuxpilot setup` there: it finds your NuxPilot and links to it.

## A second copy

To try things out beside your own NuxPilot, make a copy with its own name:

```sh
pnpm nuxpilot setup --name pilot-test
```

It gets its own Workers (`pilot-test-web` and `pilot-test-engine`), database, file storage, secrets and owner account, on the same Cloudflare account and plan. Nothing is shared with your main one. Its details are in `.nuxpilot/pilot-test`.

Use the same name to deploy or update it: `pnpm nuxpilot deploy --name pilot-test`. Without `--name`, every command works on your main copy. Where these guides say `nuxpilot-web`, `nuxpilot-engine`, `nuxpilot-db` or `nuxpilot-files`, read your copy's name instead of `nuxpilot`.

To remove it, see [Delete everything](20-privacy-and-your-data.md#delete-everything), and take care to pick the parts with the copy's name.

## Use your own domain later

```sh
pnpm nuxpilot setup --domain pilot.yourdomain.com
```

The domain must be on the same Cloudflare account. The `workers.dev` address then stops working. Passkeys belong to one address, so sign in with your password and add them again. Messaging apps that send to the old address need connecting again in **Settings → Channels**.

## Turn on agent tracing (optional)

To see each of Pilot's turns (model calls, tool calls, timings) in the Cloudflare dashboard, turn on agent tracing once for your account: **dashboard → Observability → Settings → agent tracing**. Then look under **dashboard → Agents → nuxpilot-engine**.

## Web search

Pilot can search the web from the start, using a few free sources. To search the whole web, connect a free Firecrawl account or add credits at Cloudflare: see [Web search](21-web-search.md). Your AI model key doesn't cover web search.
