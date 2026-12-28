import { describe, expect, it } from "vitest";
import { burstSteps, COMMANDS, helpText, howToStop, parseCommand, stopSenders } from "../src/channels/commands";

describe("chat commands", () => {
  it("knows a message that is only a known command", () => {
    expect(parseCommand("/new")).toBe("new");
    expect(parseCommand("  /STOP  ")).toBe("stop");
    expect(parseCommand("/status@pilot_bot")).toBe("status");
    expect(parseCommand("/status now")).toBeNull();
    expect(parseCommand("/frobnicate")).toBeNull();
    expect(parseCommand("please /stop")).toBeNull();
    expect(parseCommand(undefined)).toBeNull();
  });

  it("finds who sent /stop in each platform's webhook", () => {
    const wa = (text: string) => JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ from: "447700900123", from_user_id: "GB.1", type: "text", text: { body: text } }] } }] }] });
    expect(stopSenders("whatsapp", wa("/stop"))).toEqual(["447700900123", "GB.1"]);
    expect(stopSenders("whatsapp", wa("don't /stop"))).toEqual([]);
    const fb = (message: object) => JSON.stringify({ entry: [{ messaging: [{ sender: { id: "77" }, message }] }] });
    expect(stopSenders("messenger", fb({ text: "/Stop" }))).toEqual(["77"]);
    expect(stopSenders("messenger", fb({ text: "/stop", is_echo: true }))).toEqual([]);
    const slack = (event: object) => JSON.stringify({ type: "event_callback", event: { type: "message", channel_type: "im", user: "U1", text: "/stop", ...event } });
    expect(stopSenders("slack", slack({}))).toEqual(["U1"]);
    expect(stopSenders("slack", slack({ text: " /stop" }))).toEqual(["U1"]);
    expect(stopSenders("slack", slack({ channel_type: "channel" }))).toEqual([]);
    expect(stopSenders("slack", slack({ bot_id: "B1" }))).toEqual([]);
    expect(stopSenders("slack", "payload=x")).toEqual([]);
  });

  it("answers messages that waited together one by one, and /stop cancels what came before it", () => {
    const plan = (...texts: string[]) => {
      const { steps, dropped } = burstSteps(texts.map((text) => ({ text })));
      return { steps: steps.map((s) => (s.command ? `/${s.command}` : s.messages.map((m) => m.text).join("+"))), dropped: dropped.map((m) => m.text) };
    };
    expect(plan("12 x 12?", "/model")).toEqual({ steps: ["12 x 12?", "/model"], dropped: [] });
    expect(plan("/status", "/new")).toEqual({ steps: ["/status", "/new"], dropped: [] });
    expect(plan("/model", "a", "b", "/usage", "c")).toEqual({ steps: ["/model", "a+b", "/usage", "c"], dropped: [] });
    expect(plan("a", "/status", "/stop")).toEqual({ steps: ["/stop"], dropped: ["a", "/status"] });
    expect(plan("a", "/stop", "b", " /stop", "c")).toEqual({ steps: ["/stop", "c"], dropped: ["a", "/stop", "b"] });
    expect(plan()).toEqual({ steps: [], dropped: [] });
  });

  it("says in Slack, and only there, that a command needs a space in front", () => {
    expect(helpText("Pilot", "slack")).toContain("In Slack, type a space before the slash");
    expect(howToStop("slack")).toBe("/stop with a space in front");
    for (const p of ["telegram", "discord", "whatsapp", "messenger"]) {
      expect(helpText("Pilot", p)).toBe(helpText("Pilot"));
      expect(howToStop(p)).toBe("/stop");
    }
    expect(helpText("Pilot")).not.toContain("Slack");
    for (const c of COMMANDS) expect(parseCommand(` /${c.name}`)).toBe(c.name);
  });

  it("lists every command in /help, and Telegram's limits hold", () => {
    const help = helpText("Pilot");
    for (const c of COMMANDS) {
      expect(help).toContain(`\n- /${c.name} — `);
      expect(c.name).toMatch(/^[a-z]{1,32}$/);
      expect(c.description.length).toBeLessThanOrEqual(256);
    }
  });
});
