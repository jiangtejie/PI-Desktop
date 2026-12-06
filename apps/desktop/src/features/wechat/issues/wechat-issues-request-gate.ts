/**
 * Stale-answer gate shared by the smart-issue requests of one hook instance.
 *
 * Every request takes a token from `begin()`; tokens are monotonic, and only
 * the most recently issued token is current, so the moment a newer request
 * starts, the answer of an older in-flight request can no longer be written.
 * `cancel()` kills every token issued so far — a connection switch or unmount
 * — so a late answer from the previous connection can never touch the live
 * account's state, while tokens issued after the cancel (the next connection's
 * requests) are current again.
 *
 * The gate is framework-free on purpose: the hook's race behavior is proven
 * here, without React.
 */
export type RequestGate = {
  /** Starts a request and returns its token; every older token stops being current. */
  begin(): number;
  /** Invalidates every token issued so far; tokens from later `begin` calls are current. */
  cancel(): void;
  /** True only while `token` is the most recent token and has not been cancelled. */
  isCurrent(token: number): boolean;
};

export function createRequestGate(): RequestGate {
  let issued = 0;
  let cancelledThrough = 0;
  return {
    begin() {
      issued += 1;
      return issued;
    },
    cancel() {
      cancelledThrough = issued;
    },
    isCurrent(token) {
      return token > cancelledThrough && token === issued;
    },
  };
}
