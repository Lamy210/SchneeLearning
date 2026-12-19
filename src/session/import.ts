import { sha256 } from "../shared/hash.js";

export interface SessionImportSource {
  id: string;
  client: string;
  description?: string;
}

/** Explicit user consent to import from one source in one scope. */
export interface ImportConsent {
  sourceId: string;
  scopeKey: string;
  grantedBy: string;
  grantedAt: string;
  expiresAt?: string;
}

export interface ImportedSession {
  id: string;
  sourceId: string;
  client: string;
  content: string;
  contentHash: string;
  importedAt: string;
  consentGrantedBy: string;
}

export type ImportRefusalReason =
  "no-consent" | "consent-expired" | "consent-revoked" | "scope-mismatch";

export type ImportResult =
  | { status: "imported"; session: ImportedSession }
  | { status: "duplicate"; session: ImportedSession }
  | { status: "refused"; reason: ImportRefusalReason };

export interface ImportAuditEntry {
  at: string;
  action:
    | "consent-granted"
    | "consent-revoked"
    | "imported"
    | "import-duplicate"
    | "import-refused";
  sourceId: string;
  scopeKey?: string;
  actor: string;
  detail?: string;
}

export interface ImportRequest {
  source: SessionImportSource;
  scopeKey: string;
  /** Must return already-redacted content; this module never reads client files. */
  reader: (
    source: SessionImportSource,
  ) => { content: string; client: string } | Promise<{ content: string; client: string }>;
  now?: string;
}

/**
 * Consent-gated session import (P0-10). Nothing is read from a client without
 * a valid consent, every attempt is audited, and imports are idempotent by
 * source content.
 */
export class SessionImporter {
  private readonly consents = new Map<string, ImportConsent>();
  private readonly revoked = new Set<string>();
  private readonly sessions = new Map<string, ImportedSession>();
  private readonly audit: ImportAuditEntry[] = [];

  grantConsent(consent: ImportConsent): void {
    this.consents.set(consent.sourceId, consent);
    this.revoked.delete(consent.sourceId);
    this.audit.push({
      at: consent.grantedAt,
      action: "consent-granted",
      sourceId: consent.sourceId,
      scopeKey: consent.scopeKey,
      actor: consent.grantedBy,
    });
  }

  revokeConsent(sourceId: string, actor: string, at: string): void {
    this.revoked.add(sourceId);
    this.audit.push({ at, action: "consent-revoked", sourceId, actor });
  }

  auditLog(): readonly ImportAuditEntry[] {
    return this.audit;
  }

  importedSessions(): ImportedSession[] {
    return [...this.sessions.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  /** Sources the user may import from right now. */
  listSources(
    sources: readonly SessionImportSource[],
    options: { scopeKey: string; now?: string },
  ): SessionImportSource[] {
    return sources.filter(
      (source) =>
        this.checkConsent(source.id, options.scopeKey, options.now ?? new Date().toISOString()) ===
        undefined,
    );
  }

  private checkConsent(
    sourceId: string,
    scopeKey: string,
    now: string,
  ): ImportRefusalReason | undefined {
    const consent = this.consents.get(sourceId);
    if (!consent) return "no-consent";
    if (this.revoked.has(sourceId)) return "consent-revoked";
    if (consent.scopeKey !== scopeKey) return "scope-mismatch";
    const expiry =
      consent.expiresAt === undefined ? Number.POSITIVE_INFINITY : Date.parse(consent.expiresAt);
    const nowMs = Date.parse(now);
    if (Number.isNaN(expiry) || Number.isNaN(nowMs) || expiry <= nowMs) return "consent-expired";
    return undefined;
  }

  async import(request: ImportRequest): Promise<ImportResult> {
    const now = request.now ?? new Date().toISOString();
    const refusal = this.checkConsent(request.source.id, request.scopeKey, now);
    if (refusal) {
      this.audit.push({
        at: now,
        action: "import-refused",
        sourceId: request.source.id,
        scopeKey: request.scopeKey,
        actor: "importer",
        detail: refusal,
      });
      return { status: "refused", reason: refusal };
    }

    const consent = this.consents.get(request.source.id) as ImportConsent;
    const read = await request.reader(request.source);
    const contentHash = sha256(read.content);
    const id = `imp_${sha256(`${request.source.id}:${contentHash}`).slice(0, 32)}`;
    const existing = this.sessions.get(id);
    if (existing) {
      this.audit.push({
        at: now,
        action: "import-duplicate",
        sourceId: request.source.id,
        scopeKey: request.scopeKey,
        actor: consent.grantedBy,
      });
      return { status: "duplicate", session: existing };
    }

    const session: ImportedSession = {
      id,
      sourceId: request.source.id,
      client: read.client,
      content: read.content,
      contentHash,
      importedAt: now,
      consentGrantedBy: consent.grantedBy,
    };
    this.sessions.set(id, session);
    this.audit.push({
      at: now,
      action: "imported",
      sourceId: request.source.id,
      scopeKey: request.scopeKey,
      actor: consent.grantedBy,
    });
    return { status: "imported", session };
  }
}
