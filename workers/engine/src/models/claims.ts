import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4Content, LanguageModelV4Message, LanguageModelV4StreamPart, LanguageModelV4Usage } from "@ai-sdk/provider";
import { type LanguageModel, wrapLanguageModel } from "ai";
import { STEP_NOTE } from "../agents/message-text";
import { turnsOf } from "./fit";

/**
 * Small models sometimes write "I've saved it as a file" without calling the tool that saves it,
 * and the owner finds out when the file is needed. So a reply that says so, when no tool did it, is
 * not the end yet: the model gets one chance to do it, and if it still doesn't, the reply says that
 * nothing was saved.
 */
export interface ClaimOptions {
  /** Is there something at this workspace path? */
  exists: (path: string) => Promise<boolean>;
}

export type Claim = { kind: "file"; path?: string } | { kind: "memory" };

const TOOL = { file: "write", memory: "set_context" } as const;

const PATH = /\/workspace\/[^\s`'"<>()[\]{}*|]+/g;
/** "I've saved the list as a file", "I saved it to list.md". */
const SAVED_FILE = /\bI(?:['’]ve| have)?\s+(?:(?:also|just|now|successfully)\s+)?(?:saved|created|written|wrote|stored)\b[^\n]{0,200}?(?:\bfile\b|\w\.(?:md|txt|csv|json|html|pdf|docx|xlsx)\b)/i;
/** The line the system prompt asks for once a fact is saved, and other ways to say it. */
const REMEMBERED = /^[\s>*_-]*Noted:|\bI(?:['’]ve| have)\s[^.\n]{0,60}\b(?:to|in) (?:my|your|the) (?:long-term )?memory\b/im;

/** What this reply says was saved although no tool did it. Null when all is well. */
export async function emptyClaim(reply: string, prompt: readonly LanguageModelV4Message[], o: ClaimOptions): Promise<Claim | null> {
  const parts = (ms: readonly LanguageModelV4Message[]) => ms.flatMap((m): Extract<LanguageModelV4Message, { role: "assistant" | "tool" }>["content"][number][] => (m.role === "assistant" || m.role === "tool" ? m.content : []));
  const used = parts(turnsOf(prompt.filter((m) => m.role !== "system")).at(-1) ?? []).flatMap((p) => (p.type === "tool-call" ? [p.toolName] : []));
  // A path that a tool was given or returned, now or earlier: the model knows more about it than we do.
  const work = JSON.stringify(parts(prompt).filter((p) => p.type === "tool-call" || p.type === "tool-result"));
  for (const [found] of reply.matchAll(PATH)) {
    const path = found.replace(/[.,:;!?…]+$/, "");
    // A folder, or a pattern such as /workspace/…/file.pdf, is not a file it says it saved.
    if (!/\.\w{1,8}$/.test(path) || path.includes("…") || work.includes(path)) continue;
    if (!(await o.exists(path))) return { kind: "file", path };
  }
  if (!used.length && !reply.includes("/workspace/") && SAVED_FILE.test(reply)) return { kind: "file" };
  if (!used.includes("set_context") && REMEMBERED.test(reply)) return { kind: "memory" };
  return null;
}

const doIt = (c: Claim) =>
  c.kind === "file"
    ? `${STEP_NOTE} Your reply ${c.path ? `names ${c.path}, but there is no such file` : "says a file was saved"}, and you called no tool that saves one. If the owner asked for a file, save it now by calling the ${TOOL.file} tool with the full content. If they didn't, answer only: OK`
    : `${STEP_NOTE} Your reply says something was saved to memory, but you didn't call ${TOOL.memory}, so nothing was. If the owner told you something to remember, save it now by calling ${TOOL.memory}. If not, answer only: OK`;

/** Ends a reply whose claim stayed empty. */
export const claimNote = (c: Claim) =>
  c.kind === "file"
    ? `Note from NuxPilot: ${c.path ? `there is no file at ${c.path}` : "no file was saved with this reply"}. If you wanted one, ask again.`
    : "Note from NuxPilot: nothing was saved to memory with this reply. If you wanted it remembered, ask again.";

/** The model for one turn, with its claims checked. Only streamed replies: those are the ones the owner reads. */
export function keepingItsWord(model: LanguageModel, opts: ClaimOptions): LanguageModel {
  if (typeof model === "string") return model;
  const inner = wrapLanguageModel({ model: model as never, middleware: [] }) as LanguageModelV4;
  let asked = false;

  /** What to add to the end of a reply that made an empty claim. */
  const mend = async (claim: Claim, reply: string, o: LanguageModelV4CallOptions): Promise<{ content: LanguageModelV4Content[]; usage?: LanguageModelV4Usage }> => {
    const canDo = o.toolChoice?.type !== "none" && o.tools?.some((t) => t.name === TOOL[claim.kind]);
    if (asked || !canDo) return { content: [] };
    asked = true;
    try {
      const { content, usage } = await inner.doGenerate({
        ...o,
        prompt: [...o.prompt, { role: "assistant", content: [{ type: "text", text: reply }] }, { role: "user", content: [{ type: "text", text: doIt(claim) }] }],
      });
      // Its words are an answer to our note, not to the owner.
      return { content: content.some((p) => p.type === "tool-call") ? content.filter((p) => p.type === "tool-call" || p.type === "reasoning") : [], usage };
    } catch (err) {
      console.warn("[claims] could not ask again", String(err));
      return { content: [] };
    }
  };

  return {
    specificationVersion: "v4",
    provider: inner.provider,
    modelId: inner.modelId,
    get supportedUrls() {
      return inner.supportedUrls;
    },
    doGenerate: (o) => inner.doGenerate(o),
    doStream: async (o) => {
      const r = await inner.doStream(o);
      let reply = "";
      let working = false;
      const check = new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
        async transform(part, out) {
          if (part.type === "text-delta") reply += part.delta;
          if (part.type === "tool-call") working = true;
          if (part.type !== "finish" || working || part.finishReason.unified !== "stop" || o.abortSignal?.aborted) return out.enqueue(part);
          const claim = await emptyClaim(reply, o.prompt, opts).catch(() => null);
          if (!claim) return out.enqueue(part);
          const { content, usage } = await mend(claim, reply, o);
          console.warn("[claims] said it was saved, but it wasn't", JSON.stringify({ model: inner.modelId, kind: claim.kind, mended: content.length > 0 }));
          for (const [i, p] of content.entries()) {
            if (p.type === "tool-call") out.enqueue(p);
            if (p.type !== "reasoning") continue;
            const id = `mend-${i}`;
            out.enqueue({ type: "reasoning-start", id });
            out.enqueue({ type: "reasoning-delta", id, delta: p.text });
            out.enqueue({ type: "reasoning-end", id, ...(p.providerMetadata ? { providerMetadata: p.providerMetadata } : {}) });
          }
          if (!content.length) {
            out.enqueue({ type: "text-start", id: "claim" });
            out.enqueue({ type: "text-delta", id: "claim", delta: `\n\n${claimNote(claim)}` });
            out.enqueue({ type: "text-end", id: "claim" });
          }
          out.enqueue({ ...part, ...(content.length ? { finishReason: { unified: "tool-calls", raw: undefined } } : {}), usage: usage ? added(part.usage, usage) : part.usage });
        },
      });
      return { ...r, stream: r.stream.pipeThrough(check) };
    },
  };
}

const plus = (a: number | undefined, b: number | undefined) => (a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0));
const added = (a: LanguageModelV4Usage, b: LanguageModelV4Usage): LanguageModelV4Usage => ({
  inputTokens: {
    total: plus(a.inputTokens.total, b.inputTokens.total),
    noCache: plus(a.inputTokens.noCache, b.inputTokens.noCache),
    cacheRead: plus(a.inputTokens.cacheRead, b.inputTokens.cacheRead),
    cacheWrite: plus(a.inputTokens.cacheWrite, b.inputTokens.cacheWrite),
  },
  outputTokens: {
    total: plus(a.outputTokens.total, b.outputTokens.total),
    text: plus(a.outputTokens.text, b.outputTokens.text),
    reasoning: plus(a.outputTokens.reasoning, b.outputTokens.reasoning),
  },
});
