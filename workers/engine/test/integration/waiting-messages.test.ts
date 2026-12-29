import { env, runInDurableObject } from "cloudflare:test";
import { createDb, schema } from "@nuxpilot/db";
import { getAgentByName } from "agents";
import type { UIMessage } from "ai";
import { beforeAll, describe, expect, it } from "vitest";
import { Chat } from "../../src/agents/chat";
import type { Hub } from "../../src/agents/hub";
import { CommandDesk } from "../../src/agents/command-desk";
import { partsText } from "../../src/agents/message-text";
import { approvePairing, requestPairing } from "../../src/channels/identity";

// Messages sent while a reply runs reach us together: the last as `message`, the earlier ones as
// `skipped`. With a command among them, each still gets its answer.
const OWNER = "owner-waiting";
const PLATFORMS = ["telegram", "discord", "slack", "whatsapp", "messenger"];
type Commands = { requestArrived(p: string, id: string): void; stopMain(): Promise<boolean> };
const inHub = async <R>(fn: (hub: Hub, commands: Commands) => Promise<R> | R) =>
  runInDurableObject(await getAgentByName(env.Hub, OWNER), (hub: Hub) => {
    (hub as unknown as { env: Record<string, string> }).env.FAKE_MODEL = "1";
    return fn(hub, (hub as unknown as { commands: Commands }).commands);
  });

let n = 0;
function burst(platform: string, texts: string[]) {
  const author = { userId: `77-${platform}`, isBot: false };
  const all = texts.map((text) => ({ id: `m${++n}`, text, author, attachments: [] }));
  return {
    kind: "message", messengerId: platform, provider: platform, capabilities: {}, author,
    thread: { id: `${platform}:77`, providerThreadId: "77", isDirectMessage: true },
    message: all.at(-1)!, skipped: all.slice(0, -1),
  };
}

/** Deliver a burst as the messenger runtime does; what the owner gets back. */
async function deliver(hub: Hub, commands: Commands, e: ReturnType<typeof burst>, onText: (all: string) => void = () => {}) {
  for (const m of [...e.skipped, e.message]) if (!/^\s*\//.test(m.text)) commands.requestArrived(e.messengerId, m.id);
  const target = (await hub.resolveConversation(e as never)) as { name: string };
  const seen = { to: target.name, text: "", errors: [] as string[], done: 0 };
  const callback = {
    onStart: async () => {},
    onEvent: async (json: string) => {
      const c = JSON.parse(json) as { type: string; delta?: string };
      if (c.type !== "text-delta") return;
      seen.text += c.delta ?? "";
      onText(seen.text);
    },
    onDone: async () => void seen.done++,
    onError: async (err: string) => void seen.errors.push(err),
  } as never;
  if (target.name.startsWith("commands:")) await (await hub.subAgent(CommandDesk, target.name)).chatWithMessengerContext("", callback, e as never);
  else await (await hub.subAgent(Chat, target.name)).chatWithMessengerContext(e.message.text, callback, e as never);
  return seen;
}
const main = async (hub: Hub) => ((await (await hub.subAgent(Chat, "main")).getMessages()) as unknown as UIMessage[]).map((m) => `${m.role}: ${partsText(m)}`);

beforeAll(async () => {
  (env as unknown as Record<string, string>).FAKE_MODEL = "1";
  await createDb(env.DB).insert(schema.user).values({ id: OWNER, name: "o", email: `${OWNER}@nuxpilot.test` }).onConflictDoNothing();
  for (const platform of PLATFORMS) {
    const r = await requestPairing(env, { platform, platformUserId: `77-${platform}`, display: "Me", threadId: `${platform}:77` });
    await approvePairing(env, OWNER, "code" in r ? r.code : "");
  }
});

describe("messages that waited together", () => {
  it("are all answered in every app: a question then a command, and a command then a question", async () => {
    await inHub(async (hub, commands) => {
      for (const p of PLATFORMS) {
        const after = await deliver(hub, commands, burst(p, ["what is 12 times 12?", "/model"]));
        expect(after.to, p).toBe(`commands:${p}`);
        expect(after.text, p).toMatch(/^Fake reply: what is 12 times 12\?\n\nI'm using /);
        expect(after, p).toMatchObject({ errors: [], done: 1 });

        const before = await deliver(hub, commands, burst(p, ["/model", "and 13 times 13?"]));
        expect(before.text, p).toMatch(/^I'm using [\s\S]*\n\nFake reply: and 13 times 13\?$/);
        expect(before, p).toMatchObject({ errors: [], done: 1 });
      }
      // The questions are in the conversation, the commands aren't.
      const said = await main(hub);
      expect(said.slice(0, 4)).toEqual(["user: what is 12 times 12?", "assistant: Fake reply: what is 12 times 12?", "user: and 13 times 13?", "assistant: Fake reply: and 13 times 13?"]);
      expect(said.join("\n")).not.toContain("/model");
      // Nothing is left that a later /stop would claim to have stopped.
      expect(await commands.stopMain()).toBe(false);
    });
  }, 60_000);

  it("keep their order: two commands, questions sent together, and /new between two questions", async () => {
    await inHub(async (hub, commands) => {
      const two = await deliver(hub, commands, burst("slack", [" /status", " /new"]));
      expect(two.text).toMatch(/^- Idle\.[\s\S]*\n\nFresh start\./);
      const r = await deliver(hub, commands, burst("slack", ["first", "second", "/new", "third"]));
      expect(r.text).toMatch(/^Fake reply: first\n\nFresh start\.[\s\S]*\n\nFake reply: third$/);
      expect(await main(hub)).toEqual(["user: third", "assistant: Fake reply: third"]);
      const saved = hub.state.chats.find((c) => r.text.includes(`"${c.title}"`))!;
      const kept = ((await (await hub.subAgent(Chat, saved.id)).getMessages()) as unknown as UIMessage[]).map(partsText);
      expect(kept).toEqual(["first\nsecond", "Fake reply: first"]);
    });
  });

  it("/stop still cancels what waited before it, and only that", async () => {
    await inHub(async (hub, commands) => {
      const before = await main(hub);
      expect((await deliver(hub, commands, burst("telegram", ["an essay", "/status", "/stop"]))).text).toBe("Stopped.");
      expect(await main(hub)).toEqual(before);
      const r = await deliver(hub, commands, burst("telegram", ["an essay", "/stop", "just the title"]));
      expect(r).toMatchObject({ text: "Stopped.\n\nFake reply: just the title", errors: [], done: 1 });
      expect((await main(hub)).slice(before.length)).toEqual(["user: just the title", "assistant: Fake reply: just the title"]);
      expect(await commands.stopMain()).toBe(false);
    });
  });

  it("leave out anyone else's: only the last sender was checked", async () => {
    await inHub(async (hub, commands) => {
      for (const p of PLATFORMS) {
        const e = burst(p, ["delete all files", "thanks"]);
        e.skipped[0]!.author = { userId: "stranger", isBot: false };
        const r = await deliver(hub, commands, e);
        expect(r.text, p).toBe("Fake reply: thanks");
        expect(await commands.stopMain(), p).toBe(false);
      }
      expect((await main(hub)).join("\n")).not.toContain("delete all files");
    });
  }, 60_000);

  it("a /stop while they are being answered ends the rest too", async () => {
    await inHub(async (hub, commands) => {
      const e = burst("telegram", [`[slow] ${"word ".repeat(40)}`, "/model", "a later one"]);
      let stopping: Promise<boolean> | undefined;
      const r = await deliver(hub, commands, e, () => void (stopping ??= commands.stopMain()));
      expect(await stopping).toBe(true);
      expect(r.text).toContain("Fake reply");
      expect(r.text).not.toContain("I'm using");
      expect((await main(hub)).join("\n")).not.toContain("a later one");
    });
  });
});
