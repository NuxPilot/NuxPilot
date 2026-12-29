# Skills

A **skill** is a small tool Pilot can use: instructions, and sometimes a little JavaScript, that teach it to do one job well, such as converting currencies with a particular service. Pilot writes skills, tests them, and **you approve them** before they're used.

Open **Skills** in the sidebar.

## Get Pilot to write a skill

In a web chat (not a messaging app), ask, for example:

> Write a skill called currency-convert that converts amounts between currencies using the Frankfurter API.

Pilot tries the service, writes the skill with test cases ("fixtures"), runs the tests in a sealed sandbox, fixes failures, and proposes it. You'll see **v1 waiting for review** on the Skills page.

## Review and approve

Press **Review** on the waiting version. You see:
- Pilot's note about what it does.
- **Permissions**: the websites (hosts) its code may contact, and any secrets it needs. Anything new compared with the current version is highlighted.
- Each test's input and result. If the skill uses secrets, the first tests ran **without** them, because you hadn't seen the code yet, so some may show as failed. Read the files, then press **Run tests again**.
- Every file, shown as changes against the current version.

Then:
- **Approve**: the skill (or new version) becomes active, in every chat, from your next message. Approve isn't possible while any test fails. If the version adds new hosts or secrets, you confirm them first.
- **Reject**: throw the version away.
- **Run tests again**: tests the skill with your secrets. Press it once you've read the code, or after adding a secret it needs.

A newer proposal for the same skill replaces an older waiting one.

## Use a skill

Pilot picks the right skill by itself when it helps ("how much is 750 GBP in yen?"). To ask for one on purpose, type **/** in the web chat and pick it.

## Versions, switching off and deleting

- **Versions and actions** lists every version. **Make this the current version** goes back to an earlier approved version.
- **Active** switches a skill on or off without deleting it.
- **Delete** removes the skill and every version. Chats stop using it at once.

Skill versions Pilot made itself during the nightly review are labelled. See [What Pilot learned](10-learned.md).

## Learn a skill from a web page, PDF or GitHub repo

Ask, for example, "make a skill from https://github.com/someone/some-skill" or "learn a skill from this PDF". Pilot reads the source and proposes a skill. A GitHub repo that already contains a `SKILL.md` is copied as written (without scripts). Anything else is drafted by Pilot. It always arrives as a proposal for you to approve, marked "Learned from a source you gave".

## Import a SKILL.md

Press **Import SKILL.md** and paste a skill in the Agent Skills format. Only its name, description and instructions are imported (no scripts). It's approved straight away, because you chose it. Only import what you'd be happy to paste into a chat.

## Secrets for skills

Some skills need an API key for a service. Add it under **Secrets for skills** → **Add secret**:
- **Name**: as the skill names it, for example `OPENWEATHER_KEY`.
- **Value**: the key. It's encrypted and never shown again (only its last 4 characters).
- **Header** and **Prefix**: how it's sent. The default is the `Authorization` header; the prefix might be `Bearer ` (with the space), or empty.
- **Hosts it may be sent to**: the exact hostnames of the service, separated by commas, for example `api.openweathermap.org`.

The skill's code never sees the value. NuxPilot adds it to requests only when the skill lists that secret **and** you listed that host. Only list hosts that belong to the service itself.

## How safe are skills?

Skill code runs in a sealed sandbox with a 30-second limit. It can only contact the hosts you approved; every other address is refused. A skill with no hosts has no network at all.
