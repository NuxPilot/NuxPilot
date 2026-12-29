# Web search

Pilot searches the web when you ask about something current, or something it isn't sure of. It works the same in chats, messaging apps, tasks and research.

**Your AI model key doesn't cover web search.** A key from DeepSeek, Anthropic, OpenAI or Google pays for the model that writes the answers, and so does a ChatGPT plan. Searching is a separate service.

Open **Settings → Web search** to see which level is in use.

## The three levels

| Level | What it searches | What it costs | What to set up |
|---|---|---|---|
| **Basic** | A few free sources: Wikipedia, news from the last few days, Hacker News and weather forecasts | Free | Nothing |
| **Free web search** | The whole web, with your own Firecrawl account | Free for about 500 searches a month, no card needed | Press **Connect** |
| **Full** | The whole web, through Cloudflare | About $0.25 for 1,000 searches, from credits you buy | Add credits at Cloudflare |

Pilot uses the best level you have: Cloudflare credits if there are any, then Firecrawl if it's connected, then Basic. If one runs out or stops working, the next takes over and Pilot tells you once. It goes back to the better level by itself when that works again.

Prices and limits belong to Firecrawl and Cloudflare, and can change. They were checked in December 2026.

### What Basic can and can't find

Basic is good for facts, history, people, places, big world news, technology and weather. You can ask for the news of a day ("world news 27 December") or a country; if no big story is about that country, Pilot says so and gives the top world stories. It can't find most shops, reviews, local pages or smaller news stories. When it doesn't find the answer, Pilot says so. If you know the web page, give Pilot the address: it can read any page at every level.

## Connect Firecrawl

1. Open **Settings → Web search**.
2. Under **Free web search**, press **Connect**. Firecrawl's website opens.
3. Sign in, or make a free account.
4. Choose your team if it asks, and approve. You come back to NuxPilot.

The page now shows **In use** beside Free web search. Your Firecrawl sign-in is stored encrypted and is never included in exports. If you move to a new NuxPilot, connect again there.

**Disconnect** deletes the sign-in from NuxPilot and ends the connection at Firecrawl. You can also end it on Firecrawl's website, under **Settings → Connected apps**.

A Firecrawl search uses 2 of the 1,000 free credits you get each month. If you use the same Firecrawl account for other things, they share those credits.

## Add Cloudflare credits

1. In the Cloudflare dashboard, open [**AI Gateway**](https://dash.cloudflare.com/?to=/:account/ai/ai-gateway).
2. Next to **Credits Available**, press **Manage**. Add a payment card if it asks for one.
3. Press **Top-up credits**, enter an amount, then press **Confirm and pay**. Cloudflare adds a 5% fee.
4. In NuxPilot, open **Settings → Web search** and press **Check again**. It can take a few minutes to show.

## Where Basic search looks

Thank you to the people behind these:

- [Wikipedia](https://www.wikipedia.org), including its Current events pages. Its text is available under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
- [Global Voices](https://globalvoices.org), under [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/).
- [Hacker News](https://news.ycombinator.com), through its search by [Algolia](https://hn.algolia.com).
- Weather: data from [MET Norway](https://www.met.no/en), under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

See [Privacy and your data](20-privacy-and-your-data.md) for what each service sees.
