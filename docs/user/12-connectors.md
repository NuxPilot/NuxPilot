# Connectors

Connectors plug other services (a calendar, notes, GitHub, your own tools) into Pilot, so it can use them in every chat. Each connector is a web address the service gives you, called an **MCP server**.

Open **Settings → Connectors**.

## Add a connector

Under **Add a connector**, enter:
- **Name**: for example `GitHub`.
- **URL**: the service's MCP address, for example `https://example.com/mcp`.
- **Key or token** (optional): only for services that give you a key or token instead of a sign-in page. It's stored encrypted.
- **Header name** (optional): only if the service's instructions say its key goes in a header of its own, for example `x-api-key`. Leave it empty if they mention `Authorization: Bearer`, or don't mention headers.

Press **Add connector**.

- If the service needs you to sign in, the connector shows **Authorize**. Press it, sign in on the service's page, and you come back to Settings with the connector connected.
- When it's connected, press **N tools** to see what it offers. Tools marked **read-only** only look things up.

A free connector to try: Cloudflare's documentation server, `https://docs.mcp.cloudflare.com/mcp` (no sign-in).

## When Pilot asks first

Each connector has its own approval setting:

| Setting | Meaning |
|---|---|
| **Ask before actions** (default) | Pilot asks before using any tool that isn't marked read-only |
| **Ask before every call** | Pilot asks before every tool call |
| **Never ask (trusted)** | Pilot uses every tool without asking |

In the web chat Pilot shows an approval card. On Telegram you get Approve and Deny buttons. Elsewhere, tools that need approval aren't available.

Whatever the setting, the [safety check](11-tools-and-safety.md#the-safety-check-on-outside-content) still blocks connector tools that change things once a reply has read outside content.

## Fixing and removing

- **Reconnect** appears if a connector failed (the service was down, or a sign-in expired).
- **Remove** deletes the connector and its stored sign-in.
- **"This service needs a sign-in or a key"**: you added it without one. Get a key from the service, press **Remove**, then add the connector again with the key, and with the header name if its instructions give one.
- **"The service refused the key or sign-in"**: the key is wrong or has expired, or it belongs in a header of its own. Remove the connector and add it again.

Connector sign-ins, keys and tokens are encrypted, and are never included in exports.
