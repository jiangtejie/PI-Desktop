/**
 * The audit read gate — which answer still owns the ledger body.
 *
 * Every Data-page read is asynchronous, and the page's claim on the body can
 * be revoked while a read is in flight: the shift locks, another operator
 * takes over, or the page unmounts. "Commit the last answer that arrives"
 * would let the departing operator's rows land after the reset, so the page
 * holds one monotone claim counter instead: a read takes a fresh claim before
 * its request, an answer commits only while its claim is the newest, and
 * every reset (shift lock, shift switch, unmount) revokes all outstanding
 * claims at once. The counter is a plain `{ current }` object so a React
 * `useRef` can hold it directly.
 */

/** One page's claim counter. */
export type AuditReadGate = { current: number };

/** A counter with no outstanding claims. */
export function newAuditReadGate(): AuditReadGate {
  return { current: 0 };
}

/** Take the newest claim; every older in-flight read is stale from here. */
export function beginAuditRead(gate: AuditReadGate): number {
  gate.current += 1;
  return gate.current;
}

/** Revoke every outstanding claim; the caller drops the rendered rows. */
export function invalidateAuditReads(gate: AuditReadGate): void {
  gate.current += 1;
}

/** True while `readId` is still the newest claim. */
export function auditReadIsCurrent(gate: AuditReadGate, readId: number): boolean {
  return readId === gate.current;
}
