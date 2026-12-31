<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/logo-dark.svg">
    <img src="docs/brand/logo.svg" alt="NuxPilot" height="56">
  </picture>
</h1>

> **NuxPilot is in beta.** Things may still change or break before version 1.0.0. Download an export (Settings → Backup) before you update.

A personal AI assistant you run on your own Cloudflare account. It chats on the web, Telegram, Discord, Slack, WhatsApp, Messenger and email, remembers what matters, runs scheduled tasks and background research, writes and tests its own skills, and learns from your feedback.

The assistant is called **Pilot** until you rename it (Settings → Personalise).

- Stack: Nuxt 4 (compatibility 5, Nitro v3), Cloudflare Think on the Agents SDK, better-auth in single-owner mode, D1, R2 and Durable Objects.
- **Install on Cloudflare** (recommended; needs the Workers Paid plan, $5 a month): clone, then `pnpm nuxpilot setup`. [Guide](docs/user/01-install.md).
- **Or run it in Docker** (beta, with your own AI key): `docker compose up -d --build`. [Guide and what's different](docs/user/22-docker.md).
- **User guide: [docs/user](docs/user/README.md)** (installing, setting up channels, and every feature).
- Developer docs: [build plan](docs/PLAN.md), [testing](docs/TESTING.md), [releasing](docs/RELEASING.md), and one file per phase in [docs](docs).
- [What changed in each version](CHANGELOG.md)
- **Help out:** [report a bug, ask a question or change the code](CONTRIBUTING.md). Security problems: [report them privately](SECURITY.md).

## Licence

[MIT](LICENSE)
