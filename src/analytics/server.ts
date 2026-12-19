import { randomBytes } from "node:crypto";
import type { Server } from "node:http";
import { createAdaptorServer } from "@hono/node-server";
import type { Context } from "hono";
import { Hono } from "hono";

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
 * A read-only, loopback-only analytics dashboard (AN-002..004) on Hono. It
 * requires a bearer token and a CSRF header on every request, never sets CORS
 * headers and only serves aggregate content.
 */
export async function startAnalyticsServer(
  options: AnalyticsServerOptions,
): Promise<AnalyticsServer> {
  const host = assertLoopbackHost(options.host ?? "127.0.0.1");
  const token = options.token ?? randomBytes(24).toString("hex");
  const csrfToken = options.csrfToken ?? randomBytes(24).toString("hex");
  const app = new Hono();

  // Registered first so it also wraps refusals (401/403/405): every response,
  // including errors, is uncacheable and non-sniffable. No CORS headers ever.
  app.use("*", async (c, next) => {
    await next();
    c.header("cache-control", "no-store");
    c.header("x-content-type-options", "nosniff");
    if (c.req.method === "HEAD") {
      c.res = new Response(null, { status: c.res.status, headers: c.res.headers });
    }
  });

  app.use("*", async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      return c.text(
        "読み取り専用です。承認・設定変更は schnee CLI の承認フローを使ってください。",
        405,
      );
    }
    const authorization = c.req.header("authorization") ?? "";
    const presented = authorization.startsWith("Bearer ")
      ? authorization.slice("Bearer ".length)
      : c.req.header("x-schnee-token");
    if (presented !== token) {
      c.header("www-authenticate", "Bearer");
      return c.text("unauthorized", 401);
    }
    if (c.req.header("x-schnee-csrf") !== csrfToken) {
      return c.text("missing or invalid CSRF header", 403);
    }
    const origin = c.req.header("origin");
    if (origin !== undefined) {
      let originHost = "";
      try {
        originHost = new URL(origin).hostname;
      } catch {
        originHost = "";
      }
      if (!(LOOPBACK_HOSTS as readonly string[]).includes(originHost)) {
        return c.text("cross-origin requests are not allowed", 403);
      }
    }
    // Only the exact, unnormalized paths are served: no query strings, double
    // slashes or dot segments.
    const raw = new URL(c.req.raw.url);
    if (raw.search !== "" || raw.pathname !== c.req.path) {
      return c.text("not found", 404);
    }
    await next();
  });

  const page = (c: Context) => {
    const content = options.content();
    const html = content.html ?? `<pre>${escapeHtml(content.markdown)}</pre>`;
    c.header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'");
    return c.html(
      `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>SchneeLearning analytics</title></head><body>${html}</body></html>`,
    );
  };
  app.get("/", page);
  app.get("/index.html", page);
  app.get("/api/metrics", (c) =>
    c.body(options.content().json, 200, { "content-type": "application/json; charset=utf-8" }),
  );
  app.get("/api/report.md", (c) =>
    c.body(options.content().markdown, 200, {
      "content-type": "text/markdown; charset=utf-8",
    }),
  );
  app.notFound((c) => c.text("not found", 404));
  // Never leak internals, and keep error responses uncacheable like the rest.
  app.onError((_error, c) => {
    c.header("cache-control", "no-store");
    c.header("x-content-type-options", "nosniff");
    return c.text("internal error", 500);
  });

  const server: Server = createAdaptorServer({ fetch: app.fetch }) as Server;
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
    url: `http://${host.includes(":") ? `[${host}]` : host}:${port}/`,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
