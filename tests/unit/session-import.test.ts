import { describe, expect, it } from "vitest";
import {
  type ImportConsent,
  SessionImporter,
  type SessionImportSource,
} from "../../src/session/import.js";

const NOW = "2026-12-19T00:00:00.000Z";
const SCOPE = "org-a__repo-a";
const SOURCE: SessionImportSource = { id: "claude-sessions", client: "claude-code" };

function consent(overrides: Partial<ImportConsent> = {}): ImportConsent {
  return {
    sourceId: SOURCE.id,
    scopeKey: SCOPE,
    grantedBy: "user-a",
    grantedAt: NOW,
    ...overrides,
  };
}

describe("session import consent", () => {
  it("refuses without consent and never calls the reader", async () => {
    const importer = new SessionImporter();
    let reads = 0;
    const result = await importer.import({
      source: SOURCE,
      scopeKey: SCOPE,
      now: NOW,
      reader: () => {
        reads += 1;
        return { content: "session", client: "claude-code" };
      },
    });
    expect(result).toEqual({ status: "refused", reason: "no-consent" });
    expect(reads).toBe(0);
    expect(importer.auditLog().at(-1)).toEqual(
      expect.objectContaining({ action: "import-refused", detail: "no-consent" }),
    );
  });

  it("refuses expired consent and scope mismatch", async () => {
    const importer = new SessionImporter();
    importer.grantConsent(consent({ expiresAt: "2026-12-18T00:00:00.000Z" }));
    expect(
      (
        await importer.import({
          source: SOURCE,
          scopeKey: SCOPE,
          now: NOW,
          reader: () => ({ content: "x", client: "c" }),
        })
      ).status,
    ).toBe("refused");
    expect(
      await importer.import({
        source: SOURCE,
        scopeKey: SCOPE,
        now: NOW,
        reader: () => ({ content: "x", client: "c" }),
      }),
    ).toEqual({ status: "refused", reason: "consent-expired" });

    const other = new SessionImporter();
    other.grantConsent(consent());
    expect(
      await other.import({
        source: SOURCE,
        scopeKey: "org-b__repo-b",
        now: NOW,
        reader: () => ({ content: "x", client: "c" }),
      }),
    ).toEqual({ status: "refused", reason: "scope-mismatch" });
  });

  it("imports with valid consent, idempotently by content", async () => {
    const importer = new SessionImporter();
    importer.grantConsent(consent());
    const first = await importer.import({
      source: SOURCE,
      scopeKey: SCOPE,
      now: NOW,
      reader: () => ({ content: "redacted transcript", client: "claude-code" }),
    });
    expect(first.status).toBe("imported");
    const id = first.status === "imported" ? first.session.id : "";
    expect(id).toMatch(/^imp_[a-f0-9]{32}$/);

    const second = await importer.import({
      source: SOURCE,
      scopeKey: SCOPE,
      now: NOW,
      reader: () => ({ content: "redacted transcript", client: "claude-code" }),
    });
    expect(second).toEqual({ status: "duplicate", session: expect.objectContaining({ id }) });
    expect(importer.importedSessions()).toHaveLength(1);
    expect(importer.auditLog().map((entry) => entry.action)).toEqual([
      "consent-granted",
      "imported",
      "import-duplicate",
    ]);
  });

  it("stops importing after the consent is revoked", async () => {
    const importer = new SessionImporter();
    importer.grantConsent(consent());
    importer.revokeConsent(SOURCE.id, "user-a", NOW);
    expect(
      await importer.import({
        source: SOURCE,
        scopeKey: SCOPE,
        now: NOW,
        reader: () => ({ content: "x", client: "c" }),
      }),
    ).toEqual({ status: "refused", reason: "consent-revoked" });
  });

  it("lists only sources with a currently valid consent", () => {
    const importer = new SessionImporter();
    importer.grantConsent(consent());
    importer.grantConsent(
      consent({
        sourceId: "opencode-sessions",
        scopeKey: SCOPE,
        expiresAt: "2026-12-18T00:00:00.000Z",
      }),
    );
    const sources: SessionImportSource[] = [
      SOURCE,
      { id: "opencode-sessions", client: "opencode" },
      { id: "other", client: "cli" },
    ];
    expect(
      importer.listSources(sources, { scopeKey: SCOPE, now: NOW }).map((source) => source.id),
    ).toEqual([SOURCE.id]);
  });
});
