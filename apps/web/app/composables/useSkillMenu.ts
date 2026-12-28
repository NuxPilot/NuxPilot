import type { SkillSummary } from "@nuxpilot/engine/web-types";
import { computed, nextTick, type Ref, ref, watch } from "vue";

/** The composer's "/" menu: type / and part of a name to pick a skill. */
export function useSkillMenu(input: Ref<string>, listSkills: () => Promise<SkillSummary[]>) {
  const skills = ref<{ name: string; description: string }[] | null>(null);
  const slashIndex = ref(0);
  const slashClosed = ref("");
  /** While the box holds only "/" and part of a name, the letters typed so far. */
  const slashQuery = computed(() => {
    const m = /^\/([a-z0-9_-]*)$/i.exec(input.value);
    return m && input.value !== slashClosed.value ? m[1]!.toLowerCase() : null;
  });
  const slashMatches = computed(() => {
    const q = slashQuery.value;
    if (q === null || !skills.value) return [];
    return skills.value
      .filter((s) => s.name.toLowerCase().includes(q) || (q.length > 2 && s.description.toLowerCase().includes(q)))
      .sort((a, b) => Number(b.name.startsWith(q)) - Number(a.name.startsWith(q)))
      .slice(0, 8);
  });
  watch(slashQuery, async (q) => {
    slashIndex.value = 0;
    if (q === null || skills.value) return;
    skills.value = [];
    try {
      skills.value = (await listSkills()).filter((s) => s.status === "active").map((s) => ({ name: s.name, description: s.description }));
    } catch {
      skills.value = null;
    }
  });

  function pickSkill(name: string) {
    input.value = `/${name} `;
    slashClosed.value = "";
    void nextTick(() => document.querySelector<HTMLTextAreaElement>("#chat-composer textarea")?.focus());
  }

  /** Arrow keys, Enter/Tab and Escape drive the menu while it is open (before the box sees them). */
  function onComposerKeydown(e: KeyboardEvent) {
    if (slashQuery.value === null) return;
    const n = slashMatches.value.length;
    if (e.key === "Escape") slashClosed.value = input.value;
    else if (n && e.key === "ArrowDown") slashIndex.value = (slashIndex.value + 1) % n;
    else if (n && e.key === "ArrowUp") slashIndex.value = (slashIndex.value - 1 + n) % n;
    else if (n && (e.key === "Enter" || e.key === "Tab") && !e.shiftKey) pickSkill(slashMatches.value[slashIndex.value]!.name);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  return { skills, slashIndex, slashQuery, slashMatches, pickSkill, onComposerKeydown };
}
