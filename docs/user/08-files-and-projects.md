# Files and projects

## The Files page

**Files** in the sidebar shows Pilot's workspace: one set of files shared by every chat, channel, task and research job.

- **Folders**: click to open; use the path at the top to go back up.
- **New folder**: makes one inside the folder you have open.
- **Upload**: add files from your computer (up to 25 MB each).
- **Read**: click a Markdown (`.md`) file, such as a research report, to open it as a page. Its **Export** button downloads it.
- **Download**: click any other file.
- **Delete**: the bin button. There's no undo.

Common folders:

| Folder | What's in it |
|---|---|
| `uploads/<date>/` | Files you attached in the web chat |
| `uploads/telegram/`, `uploads/email/`, … | Files sent from messaging apps and email |
| `research/` | Research reports |
| `images/<date>/` | Pictures Pilot generated |
| `projects/<name>/` | Each project's folder |
| `imported/` | Files brought across from another assistant |

## Search inside files

Type in **Search inside files**. NuxPilot searches the text of your files, including PDFs, Word documents and spreadsheets, by **words and by meaning**. Results show highlighted snippets; matches found by meaning only are marked.

Pilot uses the same search when you ask about your files ("what did the Hollybush invoice say?").

The search index updates by itself when files change. The page shows how many files are indexed, any that **failed**, and a **Reindex now** button (which also retries the failed ones). Up to 2,000 files are indexed.

Notes:
- PDFs are read from their text. A scanned PDF with no text layer can't be searched, and Pilot will say so.
- PowerPoint, RTF and EPUB files are stored but not searched.

## How Pilot uses files

Pilot can list, find, read, write, edit and delete files in the workspace, open PDFs, Office documents and pictures, and search inside them. Large files (1 MB or more, such as pictures and PDFs) are kept in Cloudflare R2 storage; that's automatic and you don't need to do anything.

You can switch any of these abilities to **Ask me first** or **Off** in **Settings → Tools** (for example, Delete files). See [Tools and safety](11-tools-and-safety.md).

## Projects

See [Projects in the chatting guide](03-chatting.md#projects). In short: a project has its own folder (`projects/<name>/`), its own instructions, its chats and its research. **Open folder in Files** on the project page takes you to the folder. A project can be exported as one zip (see [Sharing and exporting](14-sharing-and-export.md)).
