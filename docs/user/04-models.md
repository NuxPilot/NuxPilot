# Models

The model is the AI that writes Pilot's answers. Out of the box Pilot uses a free open model that runs on Cloudflare (Workers AI). It works, but a stronger model such as DeepSeek, Claude, GPT or Gemini gives much better answers and is much better at using tools.

Open **Settings → Model**.

## Jobs (tabs)

Each tab is one job (on a phone, pick the job from the drop-down). Only **Chat** is needed; the others are optional.

| Tab | Used for | If empty |
|---|---|---|
| **Chat** | Every chat, messaging app and scheduled task | The built-in Workers AI model |
| **Chat backup** | Takes over when the chat model fails before it starts answering (no credit, rate limited, wrong key, provider down) | A failure ends the reply with an error |
| **Background** | Work you don't watch: chat titles, research jobs, the nightly review | Titles use the built-in Workers AI model; research and the review use the chat model |
| **Background backup** | Takes over when the background model fails | Background work falls back to the chat backup (titles have none) |
| **Images** | Describes photos for a chat model that can't see pictures | Photos go straight to the chat model |

> Tip: pick a **backup from a different provider** than the main model, so one outage doesn't stop both. A Workers AI model makes a good free backup.

When a backup takes over, the Model page shows a notice saying when, which model failed and why. If it keeps happening, check the main model's key, credit or limits.

## Choose a model

1. **Whose model?** Pick Cloudflare, DeepSeek, Anthropic (Claude), OpenAI (GPT), Google (Gemini) or your own server. *My own server* is for a [model on your own computer](#use-a-model-on-your-own-computer). *Another provider* is for anything else AI Gateway supports.
2. **How do you pay for it?** (not asked for Cloudflare or your own server)

   | Choice | What you need |
   |---|---|
   | **My own key** | An API key from that provider. NuxPilot encrypts it and never shows it again (only its last 4 characters). Chats still go through AI Gateway. |
   | **My ChatGPT plan** (OpenAI only) | ChatGPT **Plus or Pro**. No API key. See [Use your ChatGPT plan](#use-your-chatgpt-plan). |
   | **Cloudflare credits** | Credits bought in the Cloudflare dashboard under **AI → AI Gateway → Credits**. No account with the model maker needed. |
   | **A key I stored in Cloudflare** | A key added in the Cloudflare dashboard under **AI → AI Gateway → Provider keys**. Enter its **alias** (often `default`). |

3. **API key**: paste it. NuxPilot asks the provider which models the key can use, so you also find out straight away if the key is wrong. A key you saved on one tab is offered on the others, so you only paste it once.
4. **Model**: pick one from the list. If the one you want isn't there, press **Not in the list? Type its id**.
5. Press **Save and test**. NuxPilot saves the model and sends it a tiny test message. You see **Working · 850 ms** and its reply, or **The model did not answer** with the reason.

**Which DeepSeek model?** *DeepSeek Flash* is cheap, quick and can see pictures. *DeepSeek V4 Pro* costs more and can't see pictures, so also set a model on the **Images** tab if you send photos.

### Use your ChatGPT plan

If you pay for ChatGPT **Plus or Pro**, Pilot can use that plan's allowance instead of an API key. A free ChatGPT account doesn't work: OpenAI refuses it.

1. In **Settings → Model**, choose **OpenAI**, then **My ChatGPT plan**, and press **Continue with ChatGPT**.
2. Press **Open the OpenAI sign-in**, sign in and allow NuxPilot to use your plan.
3. Your browser then shows a page that **can't be opened**. That's expected. Copy its whole address, which starts with `http://127.0.0.1`.
4. Paste it into NuxPilot and press **Finish**.
5. Pick a model and press **Save and test**.

If OpenAI wants you to sign in once more, press **Cancel**, then **Continue with ChatGPT** again.

Good to know:
- **The allowance is shared** with your own use of ChatGPT. Pilot sends its instructions, memory and the earlier messages each time, so long chats and research use it up faster. See your usage, and set a limit for NuxPilot, at [chatgpt.com/settings/usage](https://chatgpt.com/settings/usage).
- **Pilot also uses your plan when you're not there**: for messages from your apps, scheduled tasks, research and the nightly review, if you chose it for those jobs.
- **Add a Chat backup** from another provider. It answers when your allowance runs out or the connection has ended.
- **If the connection ends**, Pilot tells you to connect it again. Do that in the same place.
- **It's for Pilot only.** OpenAI doesn't allow a plan to be passed on to other apps as a general API, so use a key instead if you connect other apps to [Pilot's API](16-api-and-mcp.md).
- **To stop**, press **Disconnect** next to your account, and choose another model for each job that used it.

### Use a model on your own computer

Pilot can use a model that runs on your own computer with **LM Studio**, **Ollama** or another server that works like OpenAI's API. There's no charge per message, but the model is only there while that computer is on, and small models make more mistakes than the big ones, above all with tools. When Pilot says it saved a file or a memory but didn't, NuxPilot has it try once more, and otherwise tells you under the reply.

**What you need**
- A graphics card with **at least 12 GB** of its own memory, or a Mac with plenty of shared memory. With less it works, but slowly.
- A model that **can use tools**. Pilot needs them for memory, files, tasks and search. Models that can't are greyed out.
- [NuxPilot in Docker](22-docker.md) for a model on your home network. On Cloudflare, NuxPilot can't reach your home network, so the server needs a public **https** address, and it should ask for a key, or strangers can use it. Ollama has no keys of its own.

**Prepare the server**
- **LM Studio**: download a model. In the **Developer** section, start the server, turn on **Serve on Local Network** and create an API token.
- **Ollama**: download a model with `ollama pull`. To reach it from another device or from Docker, set `OLLAMA_HOST` to `0.0.0.0` and restart Ollama. Anyone on your network can then use it.

**Connect it**
1. In **Settings → Model**, choose **My own server**.
2. Type its address, such as `http://192.168.1.50:1234` (LM Studio) or `http://192.168.1.50:11434` (Ollama). For a server on the same computer as Docker, use `http://host.docker.internal:1234`.
3. Add the key if it has one, and press **Connect**.
4. Choose a model and a **context size**, and press **Save and test**.

The test asks the model to use a tool. **It answers, but didn't use a tool** means the model says it can, but didn't. Try the test again, and if it keeps happening, choose another model.

**Context size** is how much of a chat the model takes in at once. Pilot's own instructions and tools take 7K to 12K tokens of it, depending on the model, so 32K is a good start. A larger size needs more graphics memory. You don't have to set it in LM Studio or Ollama: NuxPilot asks for it. In LM Studio it loads the model again when it's loaded with less, and **Save and test** loads it with exactly the size you chose.

Good to know:
- **Long chats are summarised.** When a chat no longer fits, the model gets a summary of the older part. You still see the whole chat, and Pilot can search it for details the summary left out, but it may still miss some.
- **The first reply after a break is slower.** Ollama unloads a model after about 5 minutes without use, and loading it again takes several seconds.
- **Add a Chat backup.** It answers when your computer is off. It gets the chat then, so leave it empty if nothing may go to another provider.
- **For privacy**, also look at the other tabs. On Cloudflare, chats are stored there, and with **Background** empty, titles are written by Cloudflare's model. With Docker and no other model set, chats stay on your own hardware. Web search, connectors and messaging apps still use the internet.
- **One server** serves all tabs. Each tab can use a different model, but loading them in turn takes time and memory.

### Advanced

- **Max output tokens**: a limit on the length of each answer.
- **Input price** and **Output price**, in dollars per million tokens. They are used for the cost estimates and spending caps on the Usage page. NuxPilot fills them in for models it knows; check them against your provider's pricing page, because prices change. For DeepSeek it fills in the peak-hours price, so your real spend is usually lower. A model without prices isn't counted by the spending cap. Workers AI prices always come from Cloudflare.

Each tab keeps its own copy of a key. If you replace a key, do it on every tab that uses it.

Other buttons:
- **Test current**: tests what's saved without changing it.
- **Reset to default** (Chat) or **Remove** (the other tabs): deletes the setting, including any stored key.

## Where to get a key

- **DeepSeek**: platform.deepseek.com → API keys. Add credit under Top up.
- **Anthropic (Claude)**: console.anthropic.com → API keys. Add credit under Billing.
- **OpenAI (GPT)**: platform.openai.com → API keys. Add credit under Billing.
- **Google (Gemini)**: aistudio.google.com → Get API key.

## Check which model is answering

- In the web chat, the model button in the chat header.
- In a messaging app, send `/model` or `/status`.
