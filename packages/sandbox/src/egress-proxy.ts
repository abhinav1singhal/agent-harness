import { createServer, request as httpRequest, Server } from "node:http";
import { connect } from "node:net";

export const DEFAULT_ALLOWED_HOSTS = ["registry.npmjs.org", "registry.yarnpkg.com", "pypi.org", "files.pythonhosted.org"];

export function isAllowed(host: string, allowed: string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return allowed.some((a) => h === a || h.endsWith("." + a));
}

/**
 * A small allowlist proxy for the sandbox's outbound traffic (ADR 0004). Containers are pointed at it
 * through HTTP(S)_PROXY. It refuses every host not on the list.
 * Limit: this works for tools that honor the proxy variables. Hard enforcement needs the container on
 * an internal-only Docker network; that is tracked as hardening work.
 */
export function createEgressProxy(allowed: string[] = DEFAULT_ALLOWED_HOSTS): Server {
  const server = createServer((req, res) => {
    let url: URL;
    try {
      url = new URL(req.url ?? "");
    } catch {
      res.writeHead(400).end("Proxy requests must use an absolute URL");
      return;
    }
    if (!isAllowed(url.hostname, allowed)) {
      res.writeHead(403).end(`Blocked by the sandbox egress allowlist: ${url.hostname}`);
      return;
    }
    const up = httpRequest(
      { host: url.hostname, port: url.port || 80, path: url.pathname + url.search, method: req.method, headers: req.headers },
      (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      },
    );
    up.on("error", () => res.writeHead(502).end("Upstream error"));
    req.pipe(up);
  });

  server.on("connect", (req, socket, head) => {
    const [host = "", port = "443"] = (req.url ?? "").split(":");
    if (!isAllowed(host, allowed)) {
      socket.end(`HTTP/1.1 403 Forbidden\r\n\r\nBlocked by the sandbox egress allowlist: ${host}`);
      return;
    }
    const up = connect(Number(port), host, () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      up.write(head);
      up.pipe(socket);
      socket.pipe(up);
    });
    up.on("error", () => socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"));
    socket.on("error", () => up.destroy());
  });
  return server;
}
