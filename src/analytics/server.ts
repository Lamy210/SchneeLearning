import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";

/** Only loopback addresses may host the dashboard (AN-002). */
export const LOOPBACK_HOSTS = ["127.0.0.1", "::1", "localhost"] as const;

export function assertLoopbackHost(host: string): string {
  if (!(LOOPBACK_HOSTS as readonly string[]).includes(host)) {
    throw new Error(`analytics dashboard must bind to loopback, refusing ${host}`);
  }
  return host === "localhost" ? "127.0.0.1" : host;
}

export interface AnalyticsContent {
  json: string;
  markdown: string;
  html?: string;
}

export interface AnalyticsServerOptions {
  host?: string;
  port?: number;
  /** Bearer token required on every request; generated when omitted. */
  token?: string;
  /** Required in the `x-schnee-csrf` header; generated when omitted. */
  csrfToken?: string;
  /** Read-only content provider. It must never change state (AN-004). */
  content: () => AnalyticsContent;
}

export interface AnalyticsServer {
  host: string;
  port: number;
  token: string;
  csrfToken: string;
  url: string;
  close(): Promise<void>;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * A read-only, loopback-only analytics dashboard (AN-002..004). It requires a
 * bearer token and a CSRF header on every request, never sets CORS headers and
 * only serves aggregate content.
 */
export async function startAnalyticsServer(
  options: AnalyticsServerOptions,
): Promise<AnalyticsServer> {
  const host = assertLoopbackHost(options.host ?? "127.0.0.1");
  const token = options.token ?? randomBytes(24).toString("hex");
  const csrfToken = options.csrfToken ?? randomBytes(24).toString("hex");

  const server: Server = createServer((request, response) => {
    const send = (status: number, type: string, body: string): void => {
      response.writeHead(status, {
        "content-type": `${type}; charset=utf-8`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        ...(status === 401 ? { "www-authenticate": "Bearer" } : {}),
      });
      response.end(request.method === "HEAD" ? "" : body);
    };

    if (request.method !== "GET" && request.method !== "HEAD") {
      send(
        405,
        "text/plain",
        "読み取り専用です。承認・設定変更は schnee CLI の承認フローを使ってください。",
      );
      return;
    }

    const authorization = request.headers.authorization ?? "";
    const presented = authorization.startsWith("Bearer ")
      ? authorization.slice("Bearer ".length)
      : (request.headers["x-schnee-token"] as string | undefined);
    if (presented !== token) {
      send(401, "text/plain", "unauthorized");
      return;
    }
    if (request.headers["x-schnee-csrf"] !== csrfToken) {
      send(403, "text/plain", "missing or invalid CSRF header");
      return;
    }
    const origin = request.headers.origin;
    if (origin !== undefined) {
      let originHost = "";
      try {
        originHost = new URL(origin).hostname;
      } catch {
        originHost = "";
      }
      if (!(LOOPBACK_HOSTS as readonly string[]).includes(originHost)) {
        send(403, "text/plain", "cross-origin requests are not allowed");
        return;
      }
    }

    const content = options.content();
    const url = request.url ?? "/";
    if (url === "/" || url === "/index.html") {
      const html = content.html ?? `<pre>${escapeHtml(content.markdown)}</pre>`;
      send(
        200,
        "text/html",
        `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>SchneeLearning analytics</title><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"></head><body>${html}</body></html>`,
      );
      return;
    }
    if (url === "/api/metrics") {
      send(200, "application/json", content.json);
      return;
    }
    if (url === "/api/report.md") {
      send(200, "text/markdown", content.markdown);
      return;
    }
    send(404, "text/plain", "not found");
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : (options.port ?? 0);

  return {
    host,
    port,
    token,
    csrfToken,
    url: `http://${host}:${port}/`,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
