// The only door to the outside. The runtime behind it (Miniflare) answers developer addresses under
// /cdn-cgi/ (stored data, fake mail, scheduled runs), which must never be reachable, and Workers
// trust the cf-* headers that Cloudflare's network would set.
import { createServer, request } from "node:http";
import { isIP } from "node:net";

/** The path to forward, or null when it must be refused. */
export function safePath(raw) {
  let url;
  try {
    if (!raw?.startsWith("/")) return null;
    url = new URL(`http://x${raw}`);
    let path = url.pathname;
    for (let i = 0; i < 3; i++) path = decodeURIComponent(path);
    if (/^[/\\]*cdn-cgi([/\\]|$)/i.test(new URL(`http://x/${path.replace(/^[/\\]+/, "")}`).pathname)) return null;
  } catch {
    // Not decodable any further: judge it as it is.
    if (!url || /cdn-cgi/i.test(url.pathname)) return null;
  }
  return url.pathname + url.search;
}

export function safeHeaders(headers, ip) {
  const out = {};
  for (const [name, value] of Object.entries(headers)) {
    if (/^(cf-|mf-|x-nuxpilot-)/.test(name)) continue;
    out[name] = value;
  }
  // Sign-in attempts are limited per address.
  out["cf-connecting-ip"] = ip ?? "unknown";
  return out;
}

/**
 * Who is asking. Behind a proxy or tunnel every visitor arrives from the proxy's address, so a
 * stranger's wrong passwords would lock the owner out: take the last address in X-Forwarded-For,
 * the one the proxy itself added. A visitor can only write the ones before it.
 */
export function visitor(req, behindProxy) {
  const last = behindProxy ? String(req.headers["x-forwarded-for"] ?? "").split(",").at(-1).trim() : "";
  return isIP(last) ? last : req.socket.remoteAddress;
}

export function startGate({ port, target, behindProxy = false }) {
  const forward = (req, path) =>
    request({ host: target.hostname, port: target.port, method: req.method, path, headers: safeHeaders(req.headers, visitor(req, behindProxy)) });

  const server = createServer((req, res) => {
    const path = safePath(req.url);
    if (!path) return res.writeHead(404).end();
    const up = forward(req, path);
    up.on("response", (r) => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    up.on("error", () => (res.headersSent ? res.destroy() : res.writeHead(502).end("NuxPilot is starting. Try again in a moment.")));
    res.on("close", () => up.destroy());
    req.pipe(up);
  });
  server.on("upgrade", (req, socket, head) => {
    const path = safePath(req.url);
    if (!path) return socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
    const up = forward(req, path);
    const head1 = (r) => {
      const lines = [`HTTP/1.1 ${r.statusCode} ${r.statusMessage}`];
      for (let i = 0; i < r.rawHeaders.length; i += 2) lines.push(`${r.rawHeaders[i]}: ${r.rawHeaders[i + 1]}`);
      return `${lines.join("\r\n")}\r\n\r\n`;
    };
    up.on("upgrade", (r, upstream, first) => {
      socket.write(head1(r));
      if (first.length) socket.write(first);
      if (head.length) upstream.write(head);
      upstream.pipe(socket).pipe(upstream);
      upstream.on("error", () => socket.destroy());
      socket.on("close", () => upstream.destroy());
    });
    up.on("response", (r) => (socket.end(`HTTP/1.1 ${r.statusCode} ${r.statusMessage}\r\nconnection: close\r\n\r\n`), r.resume()));
    up.on("error", () => socket.destroy());
    socket.on("error", () => up.destroy());
    up.end();
  });
  // Replies stream for as long as they need.
  server.requestTimeout = 0;
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, () => resolve(server));
  });
}
