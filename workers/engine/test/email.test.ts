import PostalMime from "postal-mime";
import { describe, expect, it } from "vitest";
import { collectText } from "../src/channels/collect";
import {
  base64Lines,
  buildReply,
  htmlToText,
  isAutomated,
  noticeBody,
  notMeantForUs,
  noticeSubject,
  replySubject,
  safeAttachmentName,
  sendErrorText,
  soleSender,
  stripQuoted,
  subjectCode,
  verifySender,
} from "../src/channels/email";

const cf = (value: string) => ({ key: "arc-authentication-results", value: `i=1; mx.cloudflare.net; ${value}` });

const senderOf = async (...from: string[]) =>
  soleSender((await PostalMime.parse(`${from.map((f) => `From: ${f}\r\n`).join("")}Subject: s\r\n\r\nhi`)).headers);

describe("soleSender", () => {
  it.each([
    "Boss <boss@example.com>",
    "boss@example.com",
    '"Boss, The" <boss@example.com>',
    "=?utf-8?Q?Boss=2C_The?= <boss@example.com>",
    "=?utf-8?B?SsO2cmcgIlRoZSIgQm9zcw==?= <boss@example.com>",
    "Jörg <boss@example.com>",
    "Boss\r\n <boss@example.com>",
  ])("reads an ordinary sender: %s", async (from) => expect(await senderOf(from)).toBe("boss@example.com"));

  // Each of these names the owner and someone else; mail servers may check the other one.
  it.each([
    "boss@example.com, x@evil.com",
    "x@evil.com, boss@example.com",
    "<boss@example.com> <x@evil.com>",
    "boss@example.com x@evil.com",
    "x@evil.com <boss@example.com",
    "<boss@example.com>x@evil.com",
    "<x@evil.com <boss@example.com>>",
    "Team: boss@example.com;",
    "",
  ])("names nobody when it isn't clear: %s", async (from) => expect(await senderOf(from)).toBeNull());

  it("names nobody when there are two From lines, or none", async () => {
    expect(await senderOf("x@evil.com", "boss@example.com")).toBeNull();
    expect(await senderOf()).toBeNull();
  });
});

describe("verifySender", () => {
  it("passes on DMARC, or aligned DKIM or SPF", () => {
    expect(verifySender([cf("dkim=pass header.d=gmail.com; dmarc=pass header.from=gmail.com")], "a@gmail.com")).toEqual({ ok: true, via: "dmarc" });
    expect(verifySender([cf("dkim=pass header.d=example.com header.s=s1; dmarc=none")], "a@mail.example.com")).toEqual({ ok: true, via: "dkim" });
    expect(verifySender([cf("spf=pass smtp.mailfrom=bounce@example.com; dmarc=none")], "a@example.com")).toEqual({ ok: true, via: "spf" });
  });

  it("fails on unaligned or failed checks, and without Cloudflare's header", () => {
    expect(verifySender([cf("dkim=pass header.d=evil.com; spf=pass smtp.mailfrom=x@evil.com; dmarc=fail")], "boss@example.com").ok).toBe(false);
    expect(verifySender([{ key: "authentication-results", value: "mx.evil.com; dmarc=pass" }], "a@example.com").ok).toBe(false);
    expect(verifySender([], "a@example.com").ok).toBe(false);
  });

  it("a DMARC pass counts only for the domain it was given to", () => {
    expect(verifySender([cf("dmarc=pass header.from=evil.com")], "boss@example.com").ok).toBe(false);
    expect(verifySender([cf("dmarc=pass header.from=example.com.evil.com")], "boss@example.com").ok).toBe(false);
    expect(verifySender([cf("dmarc=pass")], "boss@example.com").ok).toBe(false);
    expect(verifySender([cf("dmarc=pass header.from=Example.com policy.dmarc=none")], "boss@example.com").ok).toBe(true);
  });

  it("only trusts the topmost Cloudflare result: forged ones below it don't count", () => {
    const headers = [cf("dkim=fail; spf=fail; dmarc=fail"), cf("dmarc=pass header.from=example.com")];
    expect(verifySender(headers, "a@example.com").ok).toBe(false);
  });
});

describe("verifySender against text the sender chose", () => {
  // The envelope address is echoed in the results, and its first half may hold anything.
  it.each([
    ['a quoted address', 'dkim=none; dmarc=fail header.from=boss.com; spf=pass smtp.mailfrom="x; dmarc=pass header.from=boss.com"@evil.com'],
    ['a quoted address, no DMARC record', 'dmarc=none; spf=pass smtp.mailfrom="x; dkim=pass header.d=boss.com ;"@evil.com'],
    ['a comment', 'dmarc=fail header.from=boss.com; spf=pass (mx.cloudflare.net: domain of "a dmarc=pass header.from=boss.com"@evil.com allows 1.2.3.4) smtp.mailfrom=evil.com'],
    ['an unquoted address', 'dmarc=fail header.from=boss.com; spf=pass smtp.mailfrom=x; dmarc=pass header.from=boss.com'],
    ['a quote that never closes', 'spf=pass smtp.mailfrom="x@evil.com; dmarc=pass header.from=boss.com'],
    ['a failed DMARC beside another pass', 'dmarc=fail header.from=boss.com; spf=pass smtp.mailfrom=x@boss.com'],
    ['a domain given twice', 'dmarc=pass header.from=evil.com header.from=boss.com'],
  ])("isn't fooled by %s", (_name, value) => expect(verifySender([cf(value)], "me@boss.com").ok).toBe(false));

  it("reads a full Cloudflare header, comments and all", () => {
    const real = 'dkim=pass header.d=gmail.com header.s=20230601 header.b="a/b;c"; dmarc=pass header.from=gmail.com policy.dmarc=none; spf=none (mx.cloudflare.net: no SPF records found for postmaster@mail-x.google.com) smtp.helo=mail-x.google.com; spf=pass (mx.cloudflare.net: domain of me@gmail.com designates 1.2.3.4 as permitted sender) smtp.mailfrom=me@gmail.com; arc=none smtp.remote-ip=1.2.3.4';
    expect(verifySender([cf(real)], "me@gmail.com")).toEqual({ ok: true, via: "dmarc" });
    expect(verifySender([cf(real.replace("dmarc=pass header.from=gmail.com policy.dmarc=none", "dmarc=none"))], "me@gmail.com")).toEqual({ ok: true, via: "dkim" });
  });

  it("needs Cloudflare to have written the header, not only to be named in it", () => {
    expect(verifySender([{ key: "authentication-results", value: "evil.com; dmarc=pass header.from=boss.com; x=mx.cloudflare.net" }], "me@boss.com").ok).toBe(false);
  });
});

describe("notMeantForUs", () => {
  const now = Date.parse("2026-12-29T12:00:00Z");
  const headers = (h: Record<string, string>) => Object.entries({ to: "Pilot <Pilot@my.test>", date: "Tue, 29 Dec 2026 11:59:00 +0000", ...h }).map(([key, value]) => ({ key, value }));
  const check = (h: Record<string, string>) => notMeantForUs(headers(h), "pilot@my.test", now);

  it("takes a new mail with the assistant in To", () => {
    expect(check({})).toBeNull();
    expect(check({ to: "a@x.test, pilot@my.test" })).toBeNull();
    expect(check({ to: "Us: pilot@my.test, b@x.test;" })).toBeNull();
  });

  it("refuses mail written to someone else, also with the assistant added in Cc", () => {
    expect(check({ to: "attacker@evil.test" })).toMatch(/not addressed/);
    expect(check({ to: "attacker@evil.test", cc: "pilot@my.test" })).toMatch(/not addressed/);
    expect(check({ to: '"pilot@my.test" <attacker@evil.test>' })).toMatch(/not addressed/);
  });

  it("refuses old, future and undated mail, and doubled headers", () => {
    expect(check({ date: "Mon, 28 Dec 2026 11:00:00 +0000" })).toBe("too old");
    expect(check({ date: "Wed, 30 Dec 2026 11:00:00 +0000" })).toMatch(/future/);
    expect(check({ date: "soon" })).toMatch(/date/);
    expect(notMeantForUs([...headers({}), { key: "to", value: "x@evil.test" }], "pilot@my.test", now)).toMatch(/more than one to/);
    expect(notMeantForUs([...headers({ subject: "a" }), { key: "subject", value: "b" }], "pilot@my.test", now)).toMatch(/more than one subject/);
  });
});

it("subjectCode finds the code however it is typed", () => {
  expect(["482 913", "Re: 482913", "code 482-913!", "4829134", "hi", undefined].map(subjectCode)).toEqual(["482913", "482913", "482913", null, null, null]);
});

describe("email text", () => {
  it("spots automated mail", () => {
    expect(isAutomated([{ key: "auto-submitted", value: "auto-replied" }])).toBe(true);
    expect(isAutomated([{ key: "auto-submitted", value: "no" }])).toBe(false);
    expect(isAutomated([{ key: "precedence", value: "bulk" }])).toBe(true);
    expect(isAutomated([{ key: "list-id", value: "<x.list>" }])).toBe(true);
    expect(isAutomated([{ key: "from", value: "Mail Delivery <MAILER-DAEMON@example.com>" }])).toBe(true);
    expect(isAutomated([{ key: "from", value: "Matt <m@example.com>" }])).toBe(false);
  });

  it("drops quoted history", () => {
    expect(stripQuoted("Sounds good.\n\nOn Tue, 1 Dec 2026 at 10:00, Pilot <c@x.com> wrote:\n> earlier")).toBe("Sounds good.");
    expect(stripQuoted("Yes\n\n-----Original Message-----\nFrom: a")).toBe("Yes");
    expect(stripQuoted("Line one\nLine two")).toBe("Line one\nLine two");
  });

  it("turns HTML into readable text", () => {
    expect(htmlToText("<style>p{}</style><p>Hi&nbsp;there</p><ul><li>One</li><li>Two</li></ul>")).toBe("Hi there\n- One\n- Two");
  });

  it("builds a threaded plain-text reply with its own Message-ID", () => {
    const raw = buildReply({
      from: "pilot@example.com",
      fromName: "Pilot",
      to: "me@gmail.com",
      subject: "Plans",
      messageId: "<abc@gmail.com>",
      references: "<root@gmail.com>",
      text: "Here you go.",
    });
    expect(raw).toMatch(/Subject: =\?utf-8\?B\?UmU6IFBsYW5z\?=/); // "Re: Plans"
    expect(raw).toMatch(/Content-Transfer-Encoding: base64/);
    const body = raw.split(/\r?\n\r?\n/).slice(1).join("").replace(/\s/g, "");
    expect(new TextDecoder().decode(Uint8Array.from(atob(body), (c) => c.charCodeAt(0)))).toBe("Here you go.");
    expect(base64Lines("é".repeat(100)).split("\r\n").every((l) => l.length <= 76)).toBe(true);
    expect(raw).toMatch(/In-Reply-To: <abc@gmail.com>/);
    expect(raw).toMatch(/References: <root@gmail.com> <abc@gmail.com>/);
    expect(raw).toMatch(/Message-ID: <[0-9a-f-]{36}@example\.com>/);
    expect(raw).toMatch(/Auto-Submitted: auto-replied/);
    expect(replySubject("RE: Plans")).toBe("RE: Plans");
    expect(replySubject("")).toBe("Re: your message");
  });

  it("names attachments safely", () => {
    expect(safeAttachmentName("../../etc/passwd", 0)).toBe("passwd");
    expect(safeAttachmentName("a:b?.pdf", 0)).toBe("a_b_.pdf");
    expect(safeAttachmentName("", 2)).toBe("attachment-3");
  });

  it("collects a turn's visible text", async () => {
    const c = collectText();
    for (const chunk of [
      { type: "reasoning-delta", delta: "hmm" },
      { type: "text-start" },
      { type: "text-delta", delta: "First." },
      { type: "text-end" },
      { type: "tool-input-start" },
      { type: "text-start" },
      { type: "text-delta", delta: "Second." },
      { type: "text-end" },
    ]) await (c.callback as unknown as { onEvent: (j: string) => Promise<void> }).onEvent(JSON.stringify(chunk));
    expect(c.text()).toBe("First.\n\nSecond.");
  });
});

describe("mail the assistant starts", () => {
  it("uses the first line as the subject, shortened", () => {
    expect(noticeSubject("Reminder: dentist at 3pm\nBring the form.")).toBe("Reminder: dentist at 3pm");
    expect(noticeSubject("   ")).toBe("A message from Pilot");
    const long = noticeSubject("x".repeat(200));
    expect(long.length).toBe(78);
    expect(long.endsWith("…")).toBe(true);
  });

  it("says how to answer", () => {
    expect(noticeBody(" Done. ")).toBe("Done.\n\n--\nReply to this email to answer Pilot.");
  });

  it("uses the owner's name for the assistant", () => {
    expect(noticeSubject("", "Ada")).toBe("A message from Ada");
    expect(noticeBody("Hi", "Ada")).toBe("Hi\n\n--\nReply to this email to answer Ada.");
  });

  it("turns Email Service error codes into something to do", () => {
    const err = (code: string) => Object.assign(new Error("x"), { code });
    expect(sendErrorText(err("E_SENDER_DOMAIN_NOT_AVAILABLE"), "pilot@me.dev")).toMatch(/wrangler email sending enable me\.dev/);
    expect(sendErrorText(err("E_RECIPIENT_SUPPRESSED"), "pilot@me.dev")).toMatch(/suppression list/);
    expect(sendErrorText(err("E_WHATEVER"), "pilot@me.dev")).toMatch(/\(E_WHATEVER\): x/);
    expect(sendErrorText(new Error("boom"), "pilot@me.dev")).toMatch(/could not be sent: boom/);
  });
});
