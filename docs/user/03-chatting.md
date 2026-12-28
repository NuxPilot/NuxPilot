# Chatting

## Send a message

Type in the box at the bottom and press **Enter** (or the **Send** button). **Shift+Enter** starts a new line. Pilot's answer appears word by word.

While Pilot works you may see:
- **Reasoning**: a collapsed "thinking" section. Click it to read how Pilot worked it out.
- **Tool rows**: one line for each thing Pilot did, such as "Searched the web", "Read a file" or "Ran JavaScript". Click a row to see the details.
- **Pictures** Pilot took with its browser or generated, shown inline.
- **"Updated memory"** when Pilot saves something about you, with a link to the change.

If you close the tab or reload while Pilot is answering, the reply carries on in the background and shows when you come back ("Recovering a reply").

The page follows the reply as it's written. Scroll up to stop following; the arrow button above the message box takes you back to the end.

**Long jobs**: Pilot can take up to 20 steps for one reply (a step can be a search, opening a page or running code). If it reaches the limit, it tells you how far it got. Say "carry on" and it continues. For a question that needs many sources, ask for [research](07-tasks-and-research.md#deep-research) instead.

## While Pilot is busy

- **Type another message**: it waits in a queue and is sent when the current reply finishes. If you go to another page first, it waits until you open that chat again.
- **Send now**: stops the current reply so your queued message goes next.
- **Stop**: ends the reply. Pilot stops working on it too, so you pay for no more of it. What was already written stays.

## Under each message

Hover over a message (or tap it on a phone) to see its buttons:

| Button | What it does |
|---|---|
| **Copy** | Copies the message text |
| **Retry** | Asks for a new answer. The earlier answers are kept. |
| **‹ 1 / 3 ›** | Pages through the answers Retry produced |
| **Use this reply** | Brings an older answer back as the current one |
| **Good answer / Bad answer** (thumbs) | Rates the answer. Your rating stays marked. Pilot's nightly review uses these. See [What Pilot learned](10-learned.md). |
| **Edit and resend** (on your own messages) | Change what you asked and get a new answer. Your new message replaces the old one and everything after it. |

## Attachments

Use the **Attach files** button (paperclip), or drag files onto the chat.
- **Pictures** go straight to the model, so Pilot can see them. If your chat model can't see pictures, set an **Images** model (see [Models](04-models.md)).
- **Other files** (PDFs, Word documents, spreadsheets, text) are saved to your workspace under `uploads/<date>/` and named in your message, so Pilot can open them.

## Talk instead of typing

Press the **microphone** button, speak, and press it again. Your speech is turned into text in the message box so you can check it before sending. Your browser asks for microphone permission the first time.

## Use a skill on purpose

Type **/** at the start of a message to see your active skills. Pick one (or type `/skill-name`) and Pilot uses that skill for your request. See [Skills](09-skills.md).

## A different model for one chat

The model button in the chat header shows which model this chat uses. Choose:
- **Chat model from Settings**: the default.
- **Background model from Settings**: usually cheaper.
- **Any Cloudflare Workers AI model** from the list.

The choice applies to this chat only, and the button then says **Own model**.

## The chat header

- **Title**: Pilot names a new chat after its first answer. Rename it any time; a name you choose is never replaced.
- **Model** button (above).
- **Share chat**: make a public read-only link. See [Sharing and exporting](14-sharing-and-export.md).
- **Export**: download the chat as PDF, Word, Markdown or HTML, or send it to yourself. See [Sharing and exporting](14-sharing-and-export.md).
- **Clear chat**: deletes the chat's messages. Memory, files and the chat itself are kept.

Messages that came from a messaging app show **via Telegram** (or the app's name) above them.

## Managing chats

Open a chat's menu with the **⋯** button on its row, by right-clicking it, or from the open chat. A long press works on touch screens.

| Action | What happens |
|---|---|
| **Rename** | Give the chat your own name |
| **Move to project** | Put it in a project, or take it out (**No project**) |
| **Archive** | Hides the chat under **Archived** at the bottom of the list. A new message in it brings it back. |
| **Unarchive** | Brings it back to the list |
| **Delete** | Deletes the chat and its history for good. Memory and files are kept. Any shared links to it stop working. |

**Main** can't be deleted. If you type `/new` in a messaging app, the old Main conversation is kept as a chat called "Main until <date, time>" and Main starts fresh.

## Projects

A project groups chats and research about one subject, with its own folder and its own instructions.

- **Create one**: the **New project** button by the chat list, or **New project…** from a chat's **Move to project** menu.
- **Project page** (click the project's name): its chats, **New chat**, **Project instructions** (which every chat in the project follows, for example "This is my dissertation. Prefer peer-reviewed sources."), **Open folder in Files**, Rename and Delete.
- Research started in a project saves its report in the project's folder, and builds on the project's earlier reports.
- When Pilot searches files from a project chat, it looks in the project's folder first.
- **Deleting a project** keeps its chats, research and files. They just leave the project.

## Search past conversations

Ask Pilot things like "what did we decide about the boiler last week?" and it searches your earlier chats. You can search them yourself with **Ctrl+K**: results appear under **In messages**.
