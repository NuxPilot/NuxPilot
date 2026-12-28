import type { Agent } from "agents";
import type { Hub } from "./hub";

/**
 * The hub class, by name. `parentAgent()` only reads the class's name, and importing the class
 * itself would make every agent file and hub.ts import each other, where load order decides
 * whether a subclass finds its base class.
 */
const HUB = { name: "Hub" } as unknown as typeof Hub;

/** The owner's hub, from one of its facets (a chat, a mission, a pairing gate, ...). */
export const parentHub = (agent: Agent<Env>) => agent.parentAgent(HUB);

/** A handle to the hub: its public methods, over RPC. */
export type HubStub = Awaited<ReturnType<typeof parentHub>>;
