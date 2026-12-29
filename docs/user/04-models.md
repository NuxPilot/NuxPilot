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

1. **Whose model?** Pick Cloudflare, DeepSeek, Anthropic (Claude), OpenAI (GPT) or Google (Gemini). *Another provider* is for anything else AI Gateway supports.
2. **How do you pay for it?** (not asked for Cloudflare)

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
