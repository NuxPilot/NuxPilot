# Usage and budget

## What costs money

| Thing | Who bills it |
|---|---|
| The Workers Paid plan | Cloudflare, $5 a month, with generous included usage |
| Workers AI models, voice transcription, voice replies, pictures, search indexing | Cloudflare, per use, after a free daily allowance (see below) |
| DeepSeek, Claude, GPT or Gemini with Cloudflare credits | Cloudflare AI Gateway credits |
| DeepSeek, Claude, GPT or Gemini with your own key | Your account with DeepSeek, Anthropic, OpenAI or Google |
| GPT with your ChatGPT plan | Nothing extra: it uses the allowance of your ChatGPT Plus or Pro plan, and doesn't count towards your spending cap |
| Pilot's browser | Cloudflare Browser Run, per minute (including 10 idle minutes before it closes) |
| Web search | Nothing for Basic. With Firecrawl connected: your free Firecrawl account, about 500 searches a month. Full: AI Gateway credits, about $0.25 for 1,000 searches. See [Web search](21-web-search.md) |
| Discord Instant DMs | Uses about 80% of the plan's included Durable Object time; may add up to roughly $3 a month |

## The Workers AI free allowance

Cloudflare measures Workers AI use in **neurons**.

- Every account gets **10,000 neurons a day free**. The count resets at **midnight UTC**.
- On the Workers Paid plan, use above that costs **$0.011 per 1,000 neurons**. Nothing stops working when the free part runs out; you are simply billed for the extra.
- On the free Workers plan, Workers AI requests fail once the day's allowance is used up.
- Some larger models (for example DeepSeek V4, Kimi and GLM) are paid-only.
- The allowance belongs to your whole Cloudflare account. Other Workers on the same account use it too.

## The Usage page

Open **Settings → Usage**. It shows:

- **Today** and **This month**: what you are likely to be billed. Workers AI use within the free allowance isn't counted; the breakdown underneath shows Workers AI and other providers separately.
- **Cloudflare Workers AI free allowance, today**: a bar showing how much of today's 10,000 neurons has been used, and when it resets. A badge says whether the figure is an **estimate** or **exact** (see below).
- **By model, this month**: calls, tokens (and how many of the input tokens the provider had cached), neurons, the list price, and the cost for each model.
- **Recent model calls**, with a **What** column showing what each call was for: a chat reply, research, the nightly review, voice input, a voice note, a voice reply, a picture, search indexing, a model test and so on.

### Where the figures come from

- **Workers AI models**: NuxPilot reads the prices from Cloudflare's model catalog automatically, so you don't need to enter them. Chat models, voice transcription (per minute of audio), voice replies (per 1,000 characters), pictures (per tile and step) and search indexing (per token) are all recorded.
- **Other providers** (DeepSeek, Claude, GPT, Gemini and so on): estimates use the prices on each model (Settings → Model → Advanced). If you didn't enter prices, those costs show as zero. Input the provider had cached (text sent again, such as earlier messages) costs much less. With your own key, NuxPilot counts it at the provider's cached price for the models it knows, and at the full price for others. DeepSeek also charges half outside its peak hours, which isn't counted, so its real bill is usually lower.

Page reading (turning files into text) and web search aren't counted on this page. Check your provider's dashboard for real billing.

### Exact figures from Cloudflare (optional)

Estimates only see what NuxPilot itself used. To see the exact neuron count for your whole account, connect a read-only Cloudflare token:

1. In the Cloudflare dashboard, open **My Profile → API Tokens → Create Token → Create Custom Token**.
2. Give it a name such as `NuxPilot usage`. Under **Permissions**, choose **Account**, **Account Analytics**, **Read**. Under **Account Resources**, choose your account.
3. Press **Continue to summary**, then **Create Token**, and copy the token.
4. Copy your **Account ID**: on the dashboard home page, open the **⋯** menu next to your account and choose **Copy account ID**.
5. In NuxPilot, on **Settings → Usage**, under **Exact figures from Cloudflare (optional)**, paste both and press **Test and connect**.

The allowance card then shows **exact** figures, refreshed every few minutes (press **Refresh** for the latest). The token can only read analytics; it can't change anything. It is stored encrypted. Press **Disconnect** to remove it.

In a messaging app, `/usage` shows spending today and this month.

## Set a spending cap

Under **Budget**:
- **Daily cap** and **Monthly cap**, in US dollars. Leave empty for no cap.
- **Stop chatting at the cap**: with this on, Pilot refuses new replies once a cap is reached, and says why above the message box, with a link to this page. Scheduled tasks are stopped too.

Press **Save budget**. Raise or remove the cap to carry on.

A cap counts billed spend only: Workers AI use within the free daily allowance doesn't count towards it. For other providers, the cap only works if those models have prices entered.
