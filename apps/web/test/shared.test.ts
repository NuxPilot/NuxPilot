import { attachedNote, repeatText, splitAttached } from "@nuxpilot/shared";
import { expect, test } from "vitest";
import { providerLabel } from "~/utils/model-catalog";

test("schedules read as people write them", () => {
  expect(repeatText("every week on monday,thursday at 18:00")).toBe("every week on Monday and Thursday at 18:00");
  expect(repeatText("every week on monday,tuesday,friday at 07:00")).toBe("every week on Monday, Tuesday and Friday at 07:00");
  expect(repeatText("every week on sunday at 09:00")).toBe("every week on Sunday at 09:00");
  expect(repeatText("every weekday at 08:00")).toBe("every weekday at 08:00");
});

test("a message is told apart from the note about its files", () => {
  const files = ["/workspace/uploads/2026-12-26/a, b [1].pdf", "/workspace/uploads/2026-12-26/c.csv"];
  expect(splitAttached(`Sum these\n\n${attachedNote(files)}`)).toEqual({ text: "Sum these", files });
  expect(splitAttached(attachedNote(files))).toEqual({ text: "", files });
  expect(splitAttached("How much?\n\n[File saved to /workspace/uploads/messenger/x.pdf. Open it with open_file.]")).toEqual({ text: "How much?", files: ["/workspace/uploads/messenger/x.pdf"] });
  expect(splitAttached("  plain  ")).toEqual({ text: "  plain  ", files: [] });
});

test("files from every messaging app show without the technical lines", () => {
  const pdf = (app: string) => `/workspace/uploads/${app}/2026-12-27/file-142020-1.pdf`;
  // Telegram, Discord, Slack, WhatsApp and Messenger all go through Think's own list (chat-sdk's describeAttachments).
  for (const app of ["telegram", "discord", "slack", "whatsapp", "messenger"]) {
    const note = `[File saved to ${pdf(app)}. Open it with open_file.]`;
    const list = `Attachments:\n- attachment 1 (application/pdf, 773 bytes, ${pdf(app)})`;
    expect(splitAttached(`What is this?\n\n${note}\n\n${list}`), app).toEqual({ text: "What is this?", files: [pdf(app)] });
    expect(splitAttached(`${note}\n\n${list}`), app).toEqual({ text: "", files: [pdf(app)] });
  }
  // A photo is shown as a picture, with nothing else.
  expect(splitAttached("Look\n\nAttachments:\n- photo (image/jpeg, 1200 bytes, r2:c/main/1)\n- cat (1).png (image/png, 9 bytes, r2:c/main/2)")).toEqual({ text: "Look", files: [] });
  expect(splitAttached("Attachments:\n- photo (image/jpeg)")).toEqual({ text: "", files: [] });
  const mail = ["/workspace/uploads/email/2026-12-27/a b.pdf", "/workspace/uploads/email/2026-12-27/c.csv"];
  expect(splitAttached(`Subject: Bill\n\nPlease check\n\nAttached (saved to the workspace):\n- ${mail.join("\n- ")}`)).toEqual({ text: "Subject: Bill\n\nPlease check", files: mail });
  // The owner's own words stay.
  for (const own of ["Attachments:\n- the lease\n- the bill", "Attachments: none", "Attached (saved to the workspace):\n- nothing"]) expect(splitAttached(own)).toEqual({ text: own, files: [] });
});

test("a model's provider has a name people know", () => {
  expect(providerLabel("workers_ai", null, "@cf/x")).toBe("Cloudflare Workers AI");
  expect(providerLabel("direct_byok", "deepseek", "deepseek-flash")).toBe("DeepSeek (your key)");
  expect(providerLabel("gateway_catalog", null, "openai/gpt-6-luna")).toBe("OpenAI through AI Gateway");
  expect(providerLabel("gateway_byok", null, "mistral/large")).toBe("AI Gateway (your key)");
});
