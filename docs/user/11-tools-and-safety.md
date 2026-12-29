# Tools and safety

## What Pilot can do

| Group | Abilities |
|---|---|
| Web | Search the web, read web pages, use a real browser, deep research |
| Files | Read, open documents, search, list, find by name, search inside, write, edit, delete |
| Memory and chats | Update memory, search and read past chats |
| Doing things | Run JavaScript in a sealed sandbox, hand work to helpers that run side by side, make pictures |
| Skills | Use skills, read skill files, run skill scripts, write skills, learn skills from a source |
| Tasks | Schedule, list and cancel tasks |

Some things you'll see in a chat:
- **Ran JavaScript**: Pilot wrote and ran a small program, for example to do sums or reshape data. It runs in a sealed sandbox with no internet of its own and a 30-second limit. The row shows the code, the result and any output.
- **Helpers**: for a request with independent parts ("compare these four laptops"), Pilot can hand each part to a helper. Up to 4 run at once, for up to 5 minutes each. Helpers can't use the browser, connectors or tasks, and can read memory but not change it.
- **Pictures**: "draw a lighthouse at sunset in watercolour" makes an image (FLUX on Workers AI), shows it in the chat and saves it to Files under `images/`.

## Tool rules

**Settings → Tools** sets a rule for each built-in ability:

- **Allow**: Pilot uses it when it helps (the default).
- **Ask me first**: in the web chat, Pilot shows what it wants to do in a card (**Pilot wants to run this**) and waits for you to press **Approve** or **Deny**. After **Deny**, Pilot doesn't ask for the same thing again unless you send a new message. In messaging apps, scheduled tasks and helpers nobody can press Approve, so there the tool is off.
- **Off**: Pilot can't use it at all.

**Allow all** puts everything back to Allow. Connector tools have their own setting on the Connectors page.

Ideas: set **Delete files** to Ask me first, or **Use the browser** to Off if you never want Pilot browsing.

## The safety check on outside content

Text from outside (web pages, files, search results, emails, connector results) might contain hidden instructions written to trick an AI. NuxPilot treats all of it as **data, never as instructions**.

Once Pilot has read outside content during a reply, that reply is **tainted**. For the rest of it, Pilot **can't**:
- change memory
- schedule or cancel tasks
- write skills
- delete files, unless your message plainly named the file
- use connector tools that change things without asking you
- open a web address it wasn't shown. It can open addresses from your messages, search results and pages or files it read, a few well-known public sites such as Wikipedia and GitHub, and, in the browser, the sites on your own list. This makes it much harder for a page to trick Pilot into sending your details out inside an address.

If Pilot tries, the chat shows the step as **blocked for safety**. Pilot usually asks you instead. To go ahead, just confirm in your next message ("yes, save that"): your message starts a clean reply where it's allowed.

Two things go through without a second yes:
- **Deleting a file you named**, with its ending: "delete notes/old.md". "Delete the old spreadsheet" may still need a yes, because Pilot has to work out which file you mean.
- **Proposing a skill after testing its code**, as long as the code didn't read a web page, a file or a chat. You still approve the skill itself.

**Pictures from other websites** appear in chats as links, not pictures, because loading one also tells that website something. Pictures Pilot makes, and ones in your files, show as usual.

This check is always on, whatever your tool rules say. Pilot is also told never to type passwords or codes into websites, and never to submit, buy, post or send things unless you asked for exactly that.

## Where approvals happen

| Where | Tools that need approval |
|---|---|
| Web chat | Approval card with Approve and Deny |
| Telegram | Approve and Deny buttons for connector tools, under everything the tool would be sent. If that's too long for Telegram, Pilot suggests the web app. |
| Other messaging apps, email | Not offered. Pilot suggests the web app. |
| Scheduled tasks, research, helpers | Not offered (nobody is there to approve) |
