import { assistantNameKey, cleanAssistantName, createDb, getToolRules, schema, setToolRules } from "@nuxpilot/db";
import { eq } from "drizzle-orm";
import { cleanBrowserSites } from "../../browser-sites";
import type { PreferencesExport } from "../../portability/bundle";
import { validTimezone } from "../../tasks/schedule";
import { HubService } from "./service";

const VENDORS: Record<string, string> = { deepseek: "DeepSeek", anthropic: "Anthropic", openai: "OpenAI", google: "Google" };
const amount = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

/** The owner's settings in a backup: everything they chose that isn't a secret. */
export class Preferences extends HubService {
  async collect(): Promise<PreferencesExport> {
    const db = createDb(this.env.DB);
    const userId = this.hub.name;
    const [name, toolRules, budget, models] = await Promise.all([
      db.query.settings.findFirst({ where: eq(schema.settings.key, assistantNameKey(userId)) }),
      getToolRules(db, userId),
      db.query.budgets.findFirst({ where: eq(schema.budgets.userId, userId) }),
      db.query.modelProfiles.findMany({ where: eq(schema.modelProfiles.userId, userId) }),
    ]);
    const { timezone, browser_sites } = this.hub.settings();
    const channels = this.hub.channelStore.channelConfig();
    return {
      ...(name ? { assistantName: JSON.parse(name.valueJson) as string } : {}),
      ...(timezone ? { timezone } : {}),
      ...(browser_sites ? { browserSites: JSON.parse(browser_sites) as unknown } : {}),
      ...(Object.keys(toolRules).length ? { toolRules } : {}),
      ...(budget ? { budget: { dailyUsd: budget.dailyUsd, monthlyUsd: budget.monthlyUsd, hardStop: budget.hardStop } } : {}),
      ...(channels.notify?.preference ? { noticePreference: channels.notify.preference } : {}),
      ...(channels.voice?.mode ? { voice: { mode: channels.voice.mode, voice: channels.voice.voice ?? "" } } : {}),
      models: models
        .filter((m) => m.active)
        .map((m) => ({ role: m.role, provider: m.provider, model: m.model, vendor: m.vendor, maxOutputTokens: m.maxOutputTokens, inputUsdPerMtok: m.inputUsdPerMtok, outputUsdPerMtok: m.outputUsdPerMtok })),
    };
  }

  /**
   * Fill in what isn't set here yet; what is here stays. Returns the settings that came in, and
   * notes on what the owner has to do. Values come from a file, so each is checked like typed input.
   */
  async restore(p: PreferencesExport): Promise<{ restored: string[]; notes: string[] }> {
    const db = createDb(this.env.DB);
    const userId = this.hub.name;
    const here = await this.collect();
    const restored: string[] = [];
    const notes: string[] = [];
    const attempt = async (label: string, wanted: boolean, fn: () => Promise<unknown>) => {
      if (!wanted) return;
      try {
        await fn();
        restored.push(label);
      } catch (err) {
        notes.push(`Not imported (${label}): ${err instanceof Error ? err.message : String(err)}`);
      }
    };

    const name = cleanAssistantName(p.assistantName);
    await attempt("assistant name", Boolean(name && !here.assistantName), () =>
      db.insert(schema.settings).values({ key: assistantNameKey(userId), valueJson: JSON.stringify(name) }).onConflictDoNothing(),
    );
    await attempt("timezone", Boolean(p.timezone && validTimezone(p.timezone) && !here.timezone), () => this.hub.setTimezone(p.timezone!));
    await attempt("tool rules", Boolean(p.toolRules && Object.keys(p.toolRules).length && !here.toolRules), () => setToolRules(db, userId, p.toolRules!));
    await attempt("browser sites", Boolean(p.browserSites && !here.browserSites && !("error" in cleanBrowserSites(p.browserSites))), () => this.hub.setBrowserSites(p.browserSites));
    await attempt("spending limits", Boolean(p.budget && !here.budget), () =>
      db.insert(schema.budgets).values({ userId, dailyUsd: amount(p.budget!.dailyUsd), monthlyUsd: amount(p.budget!.monthlyUsd), hardStop: p.budget!.hardStop !== false }).onConflictDoNothing(),
    );
    await attempt("where notices go", Boolean(p.noticePreference && !here.noticePreference), () => this.hub.setNoticePreference(p.noticePreference!));
    await attempt("voice replies", Boolean(p.voice && !here.voice), () => this.hub.setVoiceReplies(p.voice!.mode, p.voice!.voice));

    // Only Cloudflare's own models work without a key. The others are named, to be set up again.
    const have = new Set(here.models.map((m) => m.role));
    const again: string[] = [];
    for (const m of Array.isArray(p.models) ? p.models : []) {
      if (!(schema.MODEL_ROLES as readonly string[]).includes(m.role) || typeof m.model !== "string" || have.has(m.role)) continue;
      if (m.provider !== "workers_ai" || !m.model.startsWith("@cf/") || !this.env.AI) {
        again.push(`${m.role.replace("_", " ")}: ${m.vendor ? `${VENDORS[m.vendor] ?? m.vendor} ` : ""}${m.model}`);
        continue;
      }
      await attempt(`${m.role.replace("_", " ")} model`, true, () =>
        db.insert(schema.modelProfiles).values({
          id: `${userId}:${m.role}`,
          userId,
          role: m.role,
          label: `${m.role} model`,
          provider: "workers_ai",
          model: m.model,
          maxOutputTokens: amount(m.maxOutputTokens),
          inputUsdPerMtok: amount(m.inputUsdPerMtok),
          outputUsdPerMtok: amount(m.outputUsdPerMtok),
          active: true,
        }).onConflictDoNothing(),
      );
    }
    if (again.length) notes.push(`Choose these models again in Settings → Model, with your key: ${again.join(", ")}.`);
    if (restored.some((r) => r.endsWith(" model"))) await this.hub.invalidateProfiles();
    return { restored, notes };
  }
}
