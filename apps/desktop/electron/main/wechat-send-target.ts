/**
 * Target uniqueness for an outbound WeChat send.
 *
 * The injector drives WeChat's search box, so a title that is ambiguous in
 * the session directory could open the wrong chat. The sender therefore
 * refuses before any UI automation runs when the target is missing, matches
 * more than one session, or prefix-collides with another conversation (the
 * `王总` / `王总经理` class of mistake).
 */
export type SendTargetInput = { id: string; title: string };

export type SendTargetVerdict =
  | { ok: true; sessionId: string }
  | { ok: false; reason: "not_found" | "ambiguous" | "prefix_collision" };

export function checkSendTarget(
  sessions: ReadonlyArray<SendTargetInput>,
  title: string,
): SendTargetVerdict {
  const target = title.trim();
  if (target.length === 0) return { ok: false, reason: "not_found" };
  const exact = sessions.filter((session) => session.title.trim() === target);
  if (exact.length === 0) return { ok: false, reason: "not_found" };
  if (exact.length > 1) return { ok: false, reason: "ambiguous" };
  const collision = sessions.some((session) => {
    const other = session.title.trim();
    if (!other || other === target) return false;
    return other.startsWith(target) || target.startsWith(other);
  });
  if (collision) return { ok: false, reason: "prefix_collision" };
  return { ok: true, sessionId: exact[0]!.id };
}
