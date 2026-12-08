/**
 * The shell region the operator gate covers.
 *
 * The gate paints over the shell, but paint alone leaves the covered
 * workstation reachable: Tab and screen readers can still enter the rail, the
 * composer, and open panels while no operator is on shift. The shell therefore
 * renders inside this container, which goes `inert` for every gate-up state so
 * the browser withdraws the whole subtree from focus, pointer hit testing, and
 * the accessibility tree. The gate itself renders outside this container (and
 * portals its overlay), so its PIN fields stay live.
 *
 * `display: contents` stays on the container's class (`.app-chat-shell` in
 * base.css): the cover adds no box, so the shell's flex and direct-child
 * chrome rules are unchanged.
 */
import type { ReactNode } from "react";
import {
  operatorGateUp,
  type WechatOperatorStatus,
} from "./use-wechat-operator";

export function OperatorGateCover({
  status,
  className,
  children,
}: {
  /** The store's shift status; every value but `active` covers the shell. */
  status: WechatOperatorStatus;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={className} inert={operatorGateUp(status) ? true : undefined}>
      {children}
    </div>
  );
}
