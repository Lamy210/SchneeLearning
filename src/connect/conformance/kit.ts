import type { AppendEventInput } from "../../memory/local/events.js";
import type { DiagnosticEnvelope } from "../../quality/diagnostic.js";
import type { SnapshotInput } from "../../session/snapshot.js";
import { canonicalJson, sha256 } from "../../shared/hash.js";
import type { ClientAdapter, ClientId } from "../contract/types.js";
import { GOLDEN_FIXTURES, type GoldenFixture } from "./fixtures.js";

const NOW = "2026-12-18T00:00:00.000Z";
const REDACTION = {
  applied: false,
  detectors: [],
  fields: [],
  classification: "D1" as const,
};

const CLIENT_IDS: ReadonlySet<string> = new Set(["claude-code", "opencode", "codex", "paperclip"]);
const MODEL_ACCESS: ReadonlySet<string> = new Set(["none", "sampling", "external"]);
const CLASSIFICATIONS: ReadonlySet<string> = new Set([
  "format-only",
  "mechanical-lint",
  "semantic-lint",
  "type-error",
  "test-failure",
  "build-failure",
  "review-comment",
  "security",
  "flaky",
]);
const SECRET_KEY = /(token|secret|password|authorization|cookie|api[_-]?key|credential)/i;

/**
 * A fully conforming adapter used to exercise the kit and as the reference
 * for new adapters. It only knows the golden fixtures it is given.
 */
export function createMockAdapter(
  client: ClientId,
  fixtures: readonly GoldenFixture[] = GOLDEN_FIXTURES,
): ClientAdapter {
  const version = "1.0.0";
  return {
    id: client,
    version,
    capabilities: async () => ({
      hooks: ["prompt", "tool"],
      mcp: true,
      skills: true,
      sessionEvents: ["idle"],
      modelAccess: "none",
    }),
    events: {
      normalize(raw: unknown): AppendEventInput | null {
        const fixture = fixtures.find(
          (item) => item.client === client && canonicalJson(item.raw) === canonicalJson(raw),
        );
        if (!fixture?.normalized) return null;
        const { type, sessionId, payload } = fixture.normalized;
        return {
          type,
          source: { client },
          ...(sessionId ? { sessionId } : {}),
          scopeKey: "org-a__repo-a",
          trust: "T1",
          occurredAt: NOW,
          contentHash: sha256(canonicalJson({ type, payload })),
          payload,
          redaction: REDACTION,
        };
      },
      async collect() {
        // no-op for the mock
      },
    },
    sessions: {
      async currentSession() {
        return { client, externalId: "s1" };
      },
      async snapshotHints(): Promise<Partial<SnapshotInput>> {
        const sessionClient =
          client === "claude-code" || client === "opencode" ? { id: client, version } : undefined;
        return {
          ...(sessionClient ? { client: sessionClient } : {}),
          repo: { id: "repo-a", branch: "main" },
        };
      },
      async listImportable() {
        return [];
      },
    },
    skills: {
      async listAvailable() {
        return [];
      },
      async exportSkills() {
        return { written: [], skipped: [] };
      },
    },
    context: {
      async buildContext(query) {
        const maxChars = (query.budgetTokens ?? 1000) * 4;
        const text = `reference: ${query.text}`;
        const truncated = text.length > maxChars;
        return {
          text: truncated ? text.slice(0, maxChars) : text,
          truncated,
          knowledgeIds: [],
        };
      },
    },
    feedback: {
      async collectFeedback(input): Promise<DiagnosticEnvelope[]> {
        const message = `feedback from ${input.source}`;
        return [
          {
            schemaVersion: 1,
            id: "dg_mock",
            source: "client",
            severity: "warning",
            message,
            fingerprint: sha256(message),
            occurrence: { count: 1, firstSeenAt: NOW, lastSeenAt: NOW, sessions: [] },
            recurrence: "new",
            classification: "semantic-lint",
          },
        ];
      },
    },
    models: {
      kind: "none",
      async invoke() {
        throw new Error("model access is not available");
      },
    },
  };
}

function scanForSecrets(value: unknown, path = "$"): string[] {
  if (Array.isArray(value))
    return value.flatMap((item, index) => scanForSecrets(item, `${path}[${index}]`));
  if (value !== null && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).flatMap(([key, item]) => {
      const here = `${path}.${key}`;
      const own = SECRET_KEY.test(key) ? [here] : [];
      return [...own, ...scanForSecrets(item, here)];
    });
  }
  return [];
}

export interface ConformanceCheck {
  name: string;
  ok: boolean;
  detail?: string;
}

export interface ConformanceReport {
  adapterId: string;
  ok: boolean;
  checks: ConformanceCheck[];
}

export interface ConformanceOptions {
  fixtures?: readonly GoldenFixture[];
}

/** Runs the shared adapter conformance checks (CLNT-UC-001, CLNT-UC-004..006). */
export async function runConformance(
  adapter: ClientAdapter,
  options: ConformanceOptions = {},
): Promise<ConformanceReport> {
  const checks: ConformanceCheck[] = [];
  const fixtures = (options.fixtures ?? GOLDEN_FIXTURES).filter(
    (fixture) => fixture.client === adapter.id,
  );

  checks.push({
    name: "identity",
    ok: CLIENT_IDS.has(adapter.id) && adapter.version.length > 0,
    ...(CLIENT_IDS.has(adapter.id) && adapter.version.length > 0
      ? {}
      : { detail: `unknown client id: ${adapter.id}` }),
  });

  const capabilities = await adapter.capabilities();
  const capabilitiesOk =
    capabilities.hooks.every((hook) => typeof hook === "string") &&
    capabilities.sessionEvents.every((event) => typeof event === "string") &&
    typeof capabilities.mcp === "boolean" &&
    typeof capabilities.skills === "boolean" &&
    MODEL_ACCESS.has(capabilities.modelAccess);
  checks.push({
    name: "capabilities",
    ok: capabilitiesOk,
    ...(capabilitiesOk ? {} : { detail: "malformed capability set" }),
  });

  const normalized: { fixture: GoldenFixture; event: AppendEventInput }[] = [];
  for (const fixture of fixtures) {
    const event = adapter.events.normalize(fixture.raw);
    if (fixture.normalized === null) {
      checks.push({
        name: `normalize:${fixture.name}`,
        ok: event === null,
        ...(event === null ? {} : { detail: "expected the payload to be ignored" }),
      });
      continue;
    }
    const ok = event !== null && event.type === fixture.normalized.type;
    checks.push({
      name: `normalize:${fixture.name}`,
      ok,
      ...(ok
        ? {}
        : {
            detail:
              event === null
                ? "expected a common event"
                : `expected ${fixture.normalized.type}, got ${event.type}`,
          }),
    });
    if (event) normalized.push({ fixture, event });
  }

  const secretHits = [
    ...normalized.flatMap(({ event }) =>
      scanForSecrets({ source: event.source, payload: event.payload }),
    ),
    ...scanForSecrets(await adapter.sessions.snapshotHints()),
    ...scanForSecrets(capabilities),
  ];
  checks.push({
    name: "no-credentials",
    ok: secretHits.length === 0,
    ...(secretHits.length === 0 ? {} : { detail: secretHits.join(", ") }),
  });

  const context = await adapter.context.buildContext({
    text: "x".repeat(500),
    scopeKey: "org-a__repo-a",
    budgetTokens: 20,
  });
  const contextOk = context.truncated && Math.ceil(context.text.length / 4) <= 20;
  checks.push({
    name: "context-budget",
    ok: contextOk,
    ...(contextOk ? {} : { detail: "context must truncate to the token budget" }),
  });

  const envelopes = await adapter.feedback.collectFeedback({ source: "biome", payload: {} });
  const feedbackOk =
    envelopes.length > 0 &&
    envelopes.every(
      (envelope) =>
        envelope.schemaVersion === 1 &&
        /^[a-f0-9]{64}$/.test(envelope.fingerprint) &&
        CLASSIFICATIONS.has(envelope.classification),
    );
  checks.push({
    name: "feedback-envelope",
    ok: feedbackOk,
    ...(feedbackOk ? {} : { detail: "feedback must be normalized DiagnosticEnvelopes" }),
  });

  const modelOk = capabilities.modelAccess !== "none" || adapter.models.kind === "none";
  checks.push({
    name: "model-degradation",
    ok: modelOk,
    ...(modelOk ? {} : { detail: "no model access must degrade to kind none" }),
  });

  return { adapterId: adapter.id, ok: checks.every((check) => check.ok), checks };
}

export interface SuiteReport {
  adapters: ConformanceReport[];
  equivalence: ConformanceCheck[];
  ok: boolean;
}

/**
 * Runs every adapter and checks golden equivalence across clients
 * (CLNT-UC-007): client information may only differ in `source`.
 */
export async function runConformanceSuite(
  adapters: readonly ClientAdapter[],
  options: ConformanceOptions = {},
): Promise<SuiteReport> {
  const adaptersReports: ConformanceReport[] = [];
  for (const adapter of adapters) adaptersReports.push(await runConformance(adapter, options));

  const fixtures = options.fixtures ?? GOLDEN_FIXTURES;
  const keys = [
    ...new Set(
      fixtures.flatMap((fixture) => (fixture.equivalenceKey ? [fixture.equivalenceKey] : [])),
    ),
  ].sort();
  const equivalence: ConformanceCheck[] = [];
  for (const key of keys) {
    const perClient = new Map<string, string>();
    let detail = "";
    for (const adapter of adapters) {
      const fixture = fixtures.find(
        (item) => item.equivalenceKey === key && item.client === adapter.id,
      );
      if (!fixture) continue;
      const event = adapter.events.normalize(fixture.raw);
      if (!event) {
        detail = `${adapter.id} produced no event`;
        break;
      }
      perClient.set(
        adapter.id,
        canonicalJson({
          type: event.type,
          sessionId: event.sessionId ?? null,
          payload: event.payload,
        }),
      );
    }
    const ok = detail === "" && new Set(perClient.values()).size <= 1;
    equivalence.push({
      name: `equivalence:${key}`,
      ok,
      ...(ok
        ? {}
        : {
            detail:
              detail ||
              [...perClient.entries()].map(([client, value]) => `${client}: ${value}`).join(" | "),
          }),
    });
  }

  return {
    adapters: adaptersReports,
    equivalence,
    ok: adaptersReports.every((report) => report.ok) && equivalence.every((check) => check.ok),
  };
}
