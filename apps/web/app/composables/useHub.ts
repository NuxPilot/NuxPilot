import { AgentClient } from "agents/client";
import type {
  ApprovalPolicy,
  BrowserSites,
  ChatSummary,
  Hub,
  ExportFormat,
  ExportKind,
  HubState,
  McpServerView,
  ProjectSummary,
  TaskInput,
} from "@nuxpilot/engine/web-types";
import { getCurrentInstance, onBeforeUnmount, shallowRef, watch } from "vue";

/** The hub's async methods, as the browser sees them. */
type HubMethods = {
  [K in keyof Hub as Hub[K] extends (...args: never[]) => Promise<unknown> ? K : never]: Hub[K] extends (...args: infer A) => infer R ? (...args: A) => R : never;
};
type HubCall = <K extends keyof HubMethods>(method: K, ...args: Parameters<HubMethods[K]>) => Promise<Awaited<ReturnType<HubMethods[K]>>>;

/**
 * Connection to the owner's hub: the chat list (agent state, pushed to every tab) and the
 * hub's callable methods, typed from the engine itself. Client-only.
 */
function createHub(userId: string) {
  const chats = shallowRef<ChatSummary[]>([]);
  const projects = shallowRef<ProjectSummary[]>([]);
  const ready = shallowRef(false);
  const servers = shallowRef<McpServerView[]>([]);

  const client = new AgentClient<HubState>({
    agent: "Hub",
    name: userId,
    host: window.location.host,
    protocol: window.location.protocol === "https:" ? "wss" : "ws",
    onStateUpdate: (state) => {
      chats.value = state?.chats ?? [];
      projects.value = state?.projects ?? [];
      ready.value = true;
    },
  });

  const call = ((method: string, ...args: unknown[]) => client.call(method, args)) as unknown as HubCall;
  // The hub uses the browser's timezone for schedules until the owner picks one.
  let tzSent = false;
  watch(ready, (r) => {
    if (!r || tzSent) return;
    tzSent = true;
    void call("setTimezone", Intl.DateTimeFormat().resolvedOptions().timeZone, true).catch(() => {});
  });
  const refreshServers = async () => {
    servers.value = await call("listServers");
  };

  // The hub pushes MCP state on connect and whenever a server changes (connects, needs auth, fails).
  client.addEventListener("message", (event: MessageEvent) => {
    if (typeof event.data === "string" && event.data.includes('"cf_agent_mcp_servers"')) void refreshServers();
  });

  return {
    close: () => client.close(),
    chats,
    projects,
    ready,
    servers,
    refreshServers,
    createChat: (title?: string, projectId?: string | null) =>
      call("createChat", { ...(title ? { title } : {}), ...(projectId ? { projectId } : {}) }),
    moveChat: (id: string, projectId: string | null) => call("moveChat", id, projectId),
    createProject: (input: { name: string; instructions?: string }) => call("createProject", input),
    updateProject: (id: string, patch: { name?: string; instructions?: string }) => call("updateProject", id, patch),
    deleteProject: (id: string) => call("deleteProject", id),
    renameChat: (id: string, title: string) => call("renameChat", id, title),
    deleteChat: (id: string) => call("deleteChat", id),
    archiveChat: (id: string, archived = true) => call("archiveChat", id, archived),
    addServer: (input: { name: string; url: string; bearerToken?: string; keyHeader?: string }) =>
      call("addServer", input),
    removeServer: (id: string) => call("removeServer", id),
    reconnectServer: (id: string) => call("reconnectServer", id),
    setServerPolicy: (id: string, policy: ApprovalPolicy) => call("setServerPolicy", id, policy),
    indexStats: () => call("indexStats"),
    browserLiveView: () => call("browserLiveView"),
    closeBrowser: () => call("closeBrowser"),
    browserSites: () => call("browserSites"),
    setBrowserSites: (sites: BrowserSites) => call("setBrowserSites", sites),
    searchMessages: (query: string) => call("searchMessages", query),
    searchFiles: (query: string) => call("searchFiles", query),
    channelsOverview: () => call("channelsOverview"),
    connectTelegram: (token: string) =>
      call("connectTelegram", token, window.location.origin),
    connectChannel: (id: string, fields: Record<string, string>) =>
      call("connectChannel", id, fields, window.location.origin),
    disconnectChannel: (id: string) => call("disconnectChannel", id),
    shareChat: (chatId: string, days: number | null) => call("shareChat", chatId, days),
    listShares: (chatId?: string) => call("listShares", chatId),
    revokeShare: (id: string) => call("revokeShare", id),
    connectSlack: (botToken: string, signingSecret: string) => call("connectSlack", botToken, signingSecret),
    connectDiscord: (botToken: string) =>
      call("connectDiscord", botToken, window.location.origin),
    setDiscordMode: (mode: "poll" | "gateway") => call("setDiscordMode", mode),
    pushPublicKey: () => call("pushPublicKey"),
    savePushSubscription: (subscription: PushSubscriptionJSON, label: string) => call("savePushSubscription", subscription, label),
    removePushSubscription: (endpointOrId: string) => call("removePushSubscription", endpointOrId),
    listPushDevices: () => call("listPushDevices"),
    sendTestPush: () => call("sendTestPush"),
    approvePairing: (code: string) => call("approvePairing", code),
    linkEmailAddress: (address: string) => call("linkEmailAddress", address),
    cancelEmailAddress: (address: string) => call("cancelEmailAddress", address),
    unlinkIdentity: (id: string) => call("unlinkIdentity", id),
    setNoticePreference: (preference: string) => call("setNoticePreference", preference),
    setVoiceReplies: (mode: string, voice: string) => call("setVoiceReplies", mode, voice),
    sendVoiceSample: (voice: string) => call("sendVoiceSample", voice),
    sendTestNotice: () => call("sendTestNotice"),
    ownerTimezone: () => call("ownerTimezone"),
    webSearchStatus: (check: boolean) => call("webSearchStatus", check),
    connectFirecrawl: (origin: string) => call("connectFirecrawl", origin),
    finishFirecrawl: (back: { state: string; code?: string }) => call("finishFirecrawl", back),
    disconnectFirecrawl: () => call("disconnectFirecrawl"),
    chatGptStatus: () => call("chatGptStatus"),
    connectChatGpt: (other: boolean) => call("connectChatGpt", other),
    finishChatGpt: (address: string) => call("finishChatGpt", address),
    chatGptModels: () => call("chatGptModels"),
    disconnectChatGpt: () => call("disconnectChatGpt"),
    setTimezone: (tz: string) => call("setTimezone", tz),
    listTasks: () => call("listTasks"),
    createTask: (input: TaskInput) => call("createTask", input),
    updateTask: (id: string, input: TaskInput) => call("updateTask", id, input),
    setTaskEnabled: (id: string, enabled: boolean) => call("setTaskEnabled", id, enabled),
    deleteTask: (id: string) => call("deleteTask", id),
    runTaskNow: (id: string) => call("runTaskNow", id),
    listResearch: () => call("listResearch"),
    startResearch: (question: string, deliverTo?: string, projectId?: string | null) =>
      call("startResearch", question, deliverTo ?? null, projectId ?? null),
    stopResearch: (id: string) => call("stopResearch", id),
    deleteResearch: (id: string) => call("deleteResearch", id),
    exportDestinations: () => call("exportDestinations"),
    sendExport: (kind: ExportKind, ref: string, format: ExportFormat | "zip", to: "email" | "telegram") =>
      call("sendExport", kind, ref, format, to),
    listSkills: () => call("listSkills"),
    skillDetail: (name: string, version: number) => call("skillDetail", name, version),
    approveSkill: (name: string, version: number) => call("approveSkill", name, version),
    rejectSkill: (name: string, version: number) => call("rejectSkill", name, version),
    retestSkill: (name: string, version: number) => call("retestSkill", name, version),
    rollbackSkill: (name: string, version: number) => call("rollbackSkill", name, version),
    setSkillEnabled: (name: string, enabled: boolean) => call("setSkillEnabled", name, enabled),
    deleteSkill: (name: string) => call("deleteSkill", name),
    importSkill: (markdown: string) => call("importSkill", markdown),
    learningOverview: () =>
      call("learningOverview"),
    startReflection: () => call("startReflection", "manual"),
    approveProposal: (id: string, editedText?: string) => call("approveProposal", id, editedText || undefined),
    rejectProposal: (id: string) => call("rejectProposal", id),
    addRule: (text: string) => call("addRule", text),
    updateRule: (id: string, text: string) => call("updateRule", id, text),
    setRuleActive: (id: string, active: boolean) => call("setRuleActive", id, active),
    deleteRule: (id: string) => call("deleteRule", id),
    reindexDocuments: () => call("reindexDocuments"),
  };
}

type HubConnection = ReturnType<typeof createHub>;
const hubs = new Map<string, { hub: HubConnection; refs: number }>();

/**
 * The owner's hub connection, shared: the sidebar, command palette and pages all use one socket.
 * It closes when the last component using it unmounts.
 */
export function useHub(userId: string): HubConnection {
  let entry = hubs.get(userId);
  if (!entry) {
    entry = { hub: createHub(userId), refs: 0 };
    hubs.set(userId, entry);
  }
  const held = entry;
  held.refs++;
  if (getCurrentInstance()) {
    onBeforeUnmount(() => {
      if (--held.refs > 0) return;
      held.hub.close();
      hubs.delete(userId);
    });
  }
  return held.hub;
}
