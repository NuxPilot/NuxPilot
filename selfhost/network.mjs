// Which addresses NuxPilot may open. Skills, connectors and pages the assistant reads can name any
// address, so by default none on the owner's own network: a router's page, a NAS, this computer.
// The runtime checks the address a name leads to, so a public name for a private address is refused too.

const GUARD = `export default {
  async fetch(request, env) {
    try {
      return await env.PUBLIC.fetch(request);
    } catch (err) {
      if (/is not allowed/.test(String(err?.message))) throw new Error("That address is on the owner's own network, which NuxPilot in Docker doesn't open unless the owner sets NUXPILOT_HOME_NETWORK=allow.");
      throw err;
    }
  },
}`;

/**
 * The engine's own way to the owner's model server (LM Studio, Ollama), which is usually at home. A
 * binding, so only the engine's code has it, and that uses it only for the address the owner saved in
 * Settings. Skills and everything else the assistant opens still go through the guard.
 */
export const modelServer = { network: { allow: ["public", "private"], tlsOptions: { trustBrowserCas: true } } };

/** The Workers, with everything they fetch going through a guard that only reaches the internet. */
export function internetOnly(workers) {
  return [
    ...workers.map((w) => ({ ...w, outboundService: "network-guard" })),
    {
      name: "network-guard",
      compatibilityDate: "2026-12-01",
      modules: true,
      script: GUARD,
      serviceBindings: { PUBLIC: { network: { allow: ["public"], tlsOptions: { trustBrowserCas: true } } } },
    },
  ];
}
