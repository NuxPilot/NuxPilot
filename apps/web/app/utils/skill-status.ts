import type { SkillVersionStatus } from "@nuxpilot/engine/web-types";

export const VERSION_STATUS: Record<SkillVersionStatus, { label: string; color: "success" | "neutral" | "warning" | "error" }> = {
  proposed: { label: "Waiting for you", color: "warning" },
  approved: { label: "Approved", color: "success" },
  rejected: { label: "Rejected", color: "error" },
  superseded: { label: "Replaced", color: "neutral" },
};
