# Browser

Pilot has its own real Chrome browser (Cloudflare Browser Run). It can open pages, click around, read what's on screen and take screenshots, which show in the chat.

- Each chat gets its own tab. Cookies and sign-ins are shared between tabs.
- The browser shuts down after 10 idle minutes. Browser time is billed by Cloudflare, including those 10 minutes.

Open **Settings → Browser**.

## Never give Pilot your password

To let Pilot use a site you're signed in to:

1. Press **Open Live View**. A page opens showing Pilot's browser, which you can control.
2. Sign in to the site yourself.
3. Go back to your chat and ask Pilot to carry on.

Live View links let anyone who has them control the browser, and stop working after about 5 minutes. Don't share them.

The page also lists the open tabs, and **Close browser** shuts it down straight away (sign-ins made in it are lost).

## Limit which sites it may open

Under **Sites it may open**:
- **Any site**: no limits (the default).
- **Only these sites**: type one site per line, for example `bbc.co.uk`, up to 25. Subdomains are included (`example.com` covers `www.example.com`).
- **Also allow common CDNs**: most sites load scripts, fonts and pictures from these, and many pages look broken without them. Leave it ticked unless you have a reason not to.

Press **Save**. Saving restarts the browser, so sign-ins made in it are gone. If you then ask Pilot to open a site that isn't allowed, it tells you rather than trying to get round it.

## What Pilot won't do in the browser

Pilot is told never to type passwords or codes, and never to submit, buy, post or send anything unless you asked for exactly that. To switch the browser off entirely, set **Use the browser** to **Off** in **Settings → Tools**.
