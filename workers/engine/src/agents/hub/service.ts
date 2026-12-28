import type { Hub } from "../hub";

/**
 * One area of the owner's hub. The hub (agents/hub.ts) is the Durable Object: it owns storage and
 * the RPC surface. Services hold the logic of one area each and reach the rest through `hub`.
 * They live as long as the hub object, so a field here is in-memory state like one on the hub.
 */
export abstract class HubService {
  constructor(protected readonly hub: Hub) {}

  // Protected on the Durable Object class; read each time, so there is only ever the hub's own copy.
  protected get ctx(): DurableObjectState {
    return (this.hub as unknown as { ctx: DurableObjectState }).ctx;
  }

  protected get env(): Env {
    return (this.hub as unknown as { env: Env }).env;
  }
}
