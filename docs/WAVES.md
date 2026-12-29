# NuxPilot — post-audit roadmap (Waves 1–5)

Agreed 2026-12-24 after a feature audit against Hermes Agent (Nous Research) and Agent Zero.
Decisions: start with Wave 1; code execution is **JavaScript only on the $5 Workers plan** (no
containers); add **Discord and Slack**; tab titles read `Page · NuxPilot`; branding is a
placeholder until the owner designs a logo.

Each wave: build → test locally → deploy → report → commit when the owner says so.

## Wave 1 — ease of use and branding
1. **Branding**: `Page · NuxPilot` tab titles on every page; placeholder logo (`public/logo.svg`,
   favicon) in the sidebar beside the assistant's name; NuxPilot on login and setup; "About
   NuxPilot vX.Y" in the user menu. One component (`AppLogo`) so the real logo is a one-file swap.
   (The real brand replaced it on 2026-12-29: colours and fonts in `apps/web/app/assets/css/main.css`,
   icons in `apps/web/public`, the full logo in `AppWordmark.vue`.)
2. **Tooltips** on every icon-only button (an `IconButton` wrapper around `UTooltip` + `UButton`,
   reusing the existing aria-labels).
3. **Channel setup wording**: fix the "Link an account" mismatch and the `pilot@` example; make
   each guide step concrete; show per channel when the last message arrived and the last delivery
   error, so a broken webhook is visible.
4. **Model settings in plain English**: suggested models per provider instead of a blank id box;
   plain labels for the providers.
5. **Getting started checklist**: model, passkey, timezone, budget, a linked channel, email —
   what's done and what's missing, each with a link to fix it.
6. **One-line explanations** for Connectors, Skills, Learned and other terms where they appear.

Moved to Wave 2 (needs real Meta/X accounts to test): registering WhatsApp, Messenger and X
webhooks automatically through their APIs, the way Telegram's `setWebhook` already works.

## Wave 2 — messaging experience
- Photos, voice notes and files sent on Telegram/WhatsApp/etc.: images to the model, voice notes
  transcribed (Workers AI Whisper), files saved to Files.
- Approval buttons in chats (Telegram inline keyboard first) so approval-gated tools work there.
- Chat commands: `/new`, `/stop`, `/status`, `/model`, `/usage`, `/help`.
- Voice replies (Workers AI TTS) as an option.
- Automatic webhook registration for WhatsApp, Messenger, X; real-platform tests.

## Wave 3 — memory and models
- `search_chats` tool: the assistant searches past conversations (full text, then meaning).
- Memory split into "about you" and the assistant's own notes; a notice when memory changes;
  memory timeline on the Learned page; semantic recall (Vectorize).
- Model roles (chat, background, vision) with fallbacks; switch model per chat; titles, research
  and the nightly review on a cheaper background model.

## Wave 4 — doing things
- `run_code`: JavaScript in a sandboxed Dynamic Worker (Think `exec` on a codemode backend), able
  to call the assistant's tools from code.
- Sub-agents: hand off parallel pieces of work and collect results.
- Image generation (Workers AI).
- Web chat: edit and resend, `/` menu for skills, steer or queue while busy, mic input.
- Learn a skill from a URL, PDF or GitHub repo; per-tool allow / ask / deny rules.

## Wave 5 — reach and release
- Discord and Slack channels (Think / Chat SDK adapters).
- PWA + push notifications.
- NuxPilot as an MCP server and an OpenAI-compatible API.
- Import from Hermes / OpenClaw.
- Leftovers: connector bearer tokens sealed, browser tool hardening, v1.0 tag, docs site on
  nuxpilot.dev, update manifest, Nuxt 5 cutover.
