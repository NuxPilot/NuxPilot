# Run NuxPilot in Docker (beta)

You can run NuxPilot on your own computer, a home server or a VPS instead of on Cloudflare. It's the same app, running on the open-source version of Cloudflare's runtime. You need no Cloudflare account.

**We recommend [Cloudflare](01-install.md) for most people.** It's always on, needs no upkeep, and every feature works. Choose Docker if you want everything on your own hardware.

## What's different

| | Cloudflare | Docker |
|---|---|---|
| Chats, memory, tasks, skills, files, research | Yes | Yes |
| AI model | Free Cloudflare models, your own key, or your ChatGPT plan | **Your own key** (DeepSeek, Anthropic, OpenAI or Google) your [ChatGPT Plus or Pro plan](04-models.md#use-your-chatgpt-plan), or [a model on your own computer](04-models.md#use-a-model-on-your-own-computer) |
| Web search | Yes | Basic search, or a free Firecrawl account |
| Reading web pages with the web_fetch tool | Yes | No |
| Browser tool, PDF export | Yes | No (export Word or HTML instead) |
| Voice notes, voice replies, making images | Yes | No |
| Finding things by meaning | Yes | No, by words only |
| Reading Word and Excel files, and scanned PDFs | Yes | No (PDFs with text work) |
| Email | Yes | No |
| Messaging apps | Yes | Need a public https address (below) |

It's a beta: Cloudflare calls parts of the runtime it uses experimental. Back up your data.

## What you need

- **Docker** with Compose, and **git**
- 2 GB of free memory
- An API key from DeepSeek, Anthropic, OpenAI or Google, ChatGPT Plus or Pro, or [a model on your own computer](04-models.md#use-a-model-on-your-own-computer)

## Install

```sh
git clone -b release https://github.com/NuxPilot/NuxPilot.git
cd NuxPilot
docker compose up -d --build
docker compose logs nuxpilot
```

The log shows a **setup token**. Open http://localhost:8080/setup, fill in the token and create your owner account. Then open **Settings → Model**, pick your provider on the **Chat** tab, choose **My own key** and paste it. Until you do, Pilot can't answer. That one key is enough: with the other tabs empty, the chat model does those jobs too.

## Open it from other devices

Only the computer it runs on can open it at first. Browsers allow sign-in only over **https** or on `localhost`, so an address like `http://192.168.1.20:8080` doesn't work. Put something with https in front:

- **Cloudflare Tunnel**, **Tailscale Serve/Funnel**, or
- a reverse proxy with a certificate, such as **Caddy**, on a VPS.

Point it at `http://localhost:8080`. Then put your address in a file called `.env` beside `compose.yaml`, and run `docker compose up -d` again:

```sh
NUXPILOT_URL=https://pilot.example.com
```

NuxPilot limits wrong passwords per visitor. With an https address set, it takes each visitor's address from the proxy's `X-Forwarded-For` header. Tunnels, Tailscale and Caddy send it by themselves. In nginx, add `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`. Don't open port 8080 to your network as well, because anyone reaching it directly could fake that header.

Telegram, Slack, WhatsApp and Messenger send messages to that address, so it has to be reachable from the internet for them.

## Update

Make a backup first. Then, in your NuxPilot folder, get the latest release and start it:

```sh
git pull
docker compose up -d --build
```

The database updates itself when it starts.

## Back up

Everything is in the Docker volume `nuxpilot-data`, including `secrets.json`, the key that unlocks your stored API keys. Stop NuxPilot while you copy it:

```sh
docker compose stop
docker compose cp nuxpilot:/data ./nuxpilot-backup
docker compose start
```

Keep the copy private. **Settings → Backup → Download export** also works, and is how you move between Docker and Cloudflare. It leaves out keys and sign-ins.

`docker compose down -v` **deletes all your data**. Without `-v` it's kept.

## Safety

Pilot can write and run its own code. On Cloudflare that runs behind several layers of protection. Here, the container is the main one, so:

- Don't add more folders of your computer to it, and never give it the Docker socket.
- Keep the limits in `compose.yaml` (`cap_drop`, `no-new-privileges`, memory).
- Pilot, its skills and its connectors can't open addresses on your home network, such as your router's page or a NAS. To allow it, for example for a connector running at home, put `NUXPILOT_HOME_NETWORK=allow` in `.env` and run `docker compose up -d`. That opens the whole network to everything Pilot uses, so only do it if you need to.
- The model server you connect in **Settings → Model** is the one exception. It works without that setting, and only for messages to the model: skills and connectors still can't open it.
- That block is part of NuxPilot, not of Docker: the container itself can still reach your network. If you have sensitive devices on it, run NuxPilot on a separate machine or VPS.
- Keep it up to date.
