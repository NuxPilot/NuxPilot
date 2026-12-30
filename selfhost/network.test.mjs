import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { internetOnly, modelServer } from "./network.mjs";

// Nothing here needs the internet: what matters is that private addresses are refused.
const FETCH = `async (q) => { try { return new Response(await (await fetch(new URL(q.url).searchParams.get("u"))).text()); } catch (e) { return new Response("refused: " + e.message); } }`;
const worker = {
  name: "app",
  compatibilityDate: "2026-12-01",
  modules: true,
  workerLoaders: { LOADER: {} },
  // ?skill=1: from code loaded while running, as skills are.
  script: `export default { fetch(q, env) {
    if (!q.url.includes("skill=1")) return (${FETCH})(q);
    return env.LOADER.get("s", () => ({ compatibilityDate: "2026-12-01", mainModule: "m.js", modules: { "m.js": ${JSON.stringify(`export default { fetch: ${FETCH} }`)} } })).getEntrypoint().fetch(q);
  } }`,
};

test("only the engine's model server way reaches the owner's network", async () => {
  const home = createServer((_q, r) => r.end("a model")).listen(0, "127.0.0.1");
  await new Promise((r) => home.once("listening", r));
  const url = `http://127.0.0.1:${home.address().port}/`;
  const engine = {
    ...worker,
    serviceBindings: { MODEL_SERVER: modelServer },
    // The model server's way, an ordinary fetch, and the same from a skill's code.
    script: `export default { async fetch(q, env) {
      const u = new URL(q.url).searchParams.get("u");
      const plain = ${FETCH};
      const skill = env.LOADER.get("s", () => ({ compatibilityDate: "2026-12-01", mainModule: "m.js", modules: { "m.js": "export default { fetch: async (q, env) => new Response(String(env.MODEL_SERVER) + ' ' + await (await (" + ${JSON.stringify(FETCH)} + ")(q)).text()) }" } })).getEntrypoint();
      return Response.json([await (await env.MODEL_SERVER.fetch(u)).text(), await (await plain(q)).text(), await (await skill.fetch(q)).text()]);
    } }`,
  };
  const mf = new Miniflare(convertV4MiniflareOptions({ telemetry: { enabled: false }, cf: false, workers: internetOnly([engine]) }));
  try {
    const [model, plain, skill] = await (await mf.dispatchFetch(`http://x/?u=${encodeURIComponent(url)}`)).json();
    assert.equal(model, "a model");
    assert.match(plain, /^refused: .*own network/);
    assert.match(skill, /^undefined refused: .*own network/);
  } finally {
    await mf.dispose();
    home.close();
  }
});

test("addresses on the owner's own network are refused, unless allowed", async () => {
  const home = createServer((_q, r) => r.end("router page")).listen(0, "127.0.0.1");
  await new Promise((r) => home.once("listening", r));
  const { port } = home.address();
  const ask = async (workers, u, skill) => {
    const mf = new Miniflare(convertV4MiniflareOptions({ telemetry: { enabled: false }, cf: false, workers }));
    try {
      const out = [];
      for (const url of u) out.push(await (await mf.dispatchFetch(`http://x/?skill=${skill}&u=${encodeURIComponent(url)}`)).text());
      return out;
    } finally {
      await mf.dispose();
    }
  };
  const local = [`http://127.0.0.1:${port}/`, `http://localhost:${port}/`, "http://192.168.1.1/", "http://169.254.169.254/"];
  try {
    assert.deepEqual(await ask([worker], local.slice(0, 1), 0), ["router page"]);
    for (const skill of [0, 1]) for (const answer of await ask(internetOnly([worker]), local, skill)) assert.match(answer, /^refused: .*own network/);
  } finally {
    home.close();
  }
});
