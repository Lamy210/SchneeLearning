export interface SignalEvent {
  id: string;
  type: string;
  trust: "T0" | "T1" | "T2" | "T3";
  payload?: Record<string, unknown>;
}

export type SignalKind =
  | "explicit-correction"
  | "recurrence"
  | "fail-then-pass"
  | "revert"
  | "review"
  | "design-decision"
  | "skill-failure";

export interface ExtractedSignal {
  kind: SignalKind;
  strength: number; // 0..1
  reason: string;
  eventIds: string[];
}

const CORRECTION = /(今後は|常に|必ず|しないで|やめて|ではなく|instead|always|never|must|do not)/i;

function text(event: SignalEvent): string {
  const value = event.payload?.text;
  return typeof value === "string" ? value : "";
}

function file(event: SignalEvent): string | undefined {
  const value = event.payload?.file;
  return typeof value === "string" ? value : undefined;
}

function diagnosticKey(event: SignalEvent): string | undefined {
  const rule = event.payload?.ruleId ?? event.payload?.code;
  return typeof rule === "string" ? rule : undefined;
}

/** Deterministic heuristic signals (no LLM). Feeds candidate extraction. */
export function extractSignals(events: readonly SignalEvent[]): ExtractedSignal[] {
  const signals: ExtractedSignal[] = [];

  const corrections = events.filter(
    (event) =>
      event.type === "user.correction" ||
      (event.type === "prompt.submitted" && CORRECTION.test(text(event))),
  );
  if (corrections.length > 0) {
    signals.push({
      kind: "explicit-correction",
      strength: Math.min(1, 0.5 + corrections.length * 0.1),
      reason: `${corrections.length} 件の明示的訂正`,
      eventIds: corrections.map((event) => event.id),
    });
  }

  const counts = new Map<string, string[]>();
  for (const event of events) {
    const key = diagnosticKey(event);
    if (!key) continue;
    counts.set(key, [...(counts.get(key) ?? []), event.id]);
  }
  for (const [key, ids] of counts) {
    if (ids.length >= 3) {
      signals.push({
        kind: "recurrence",
        strength: Math.min(1, 0.4 + ids.length * 0.1),
        reason: `診断 ${key} が ${ids.length} 回再発`,
        eventIds: ids,
      });
    }
  }

  const failedFiles = new Set<string>();
  const recovered: string[] = [];
  for (const event of events) {
    const path = file(event);
    if (!path) continue;
    if (event.type === "tool.failed" || event.payload?.status === "failed") failedFiles.add(path);
    if (
      (event.type === "test.result" || event.type === "tool.completed") &&
      event.payload?.status !== "failed" &&
      failedFiles.has(path)
    ) {
      recovered.push(event.id);
      failedFiles.delete(path);
    }
  }
  if (recovered.length > 0) {
    signals.push({
      kind: "fail-then-pass",
      strength: Math.min(1, 0.5 + recovered.length * 0.1),
      reason: `${recovered.length} 件の失敗→成功`,
      eventIds: recovered,
    });
  }

  const reverts = events.filter(
    (event) => event.type === "git.commit" && /revert/i.test(text(event)),
  );
  if (reverts.length > 0) {
    signals.push({
      kind: "revert",
      strength: 0.8,
      reason: `${reverts.length} 件のリバート`,
      eventIds: reverts.map((event) => event.id),
    });
  }

  const reviews = events.filter((event) => event.type === "review.comment");
  if (reviews.length > 0) {
    signals.push({
      kind: "review",
      strength: Math.min(1, 0.3 + reviews.length * 0.1),
      reason: `${reviews.length} 件のレビュー`,
      eventIds: reviews.map((event) => event.id),
    });
  }

  // Design decisions: explicit architectural choices recorded in events
  const DECISION =
    /(ADR|アーキテクチャ|設計判断|design decision|architectural|tradeoff|トレードオフ)/i;
  const decisions = events.filter(
    (event) =>
      event.type === "design.decision" ||
      (event.type === "prompt.submitted" && DECISION.test(text(event))),
  );
  if (decisions.length > 0) {
    signals.push({
      kind: "design-decision",
      strength: Math.min(1, 0.6 + decisions.length * 0.1),
      reason: `${decisions.length} 件の設計判断`,
      eventIds: decisions.map((event) => event.id),
    });
  }

  // Skill failures: executable skill invocations that failed
  const skillFailures = events.filter(
    (event) =>
      event.type === "skill.failed" ||
      (event.type === "tool.failed" && typeof event.payload?.skillId === "string"),
  );
  if (skillFailures.length > 0) {
    signals.push({
      kind: "skill-failure",
      strength: Math.min(1, 0.5 + skillFailures.length * 0.15),
      reason: `${skillFailures.length} 件のSkill失敗`,
      eventIds: skillFailures.map((event) => event.id),
    });
  }

  return signals;
}
