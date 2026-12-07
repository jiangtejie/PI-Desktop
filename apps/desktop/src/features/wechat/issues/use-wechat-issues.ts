/**
 * Polling binding for the WeChat smart-issue client.
 *
 * One hook instance per connection: the mount effect resets the snapshot,
 * fetches once, and polls every `refreshMs` (60 s by default). Every request
 * takes a token from the shared request gate (see
 * `wechat-issues-request-gate`), and every continuation writes only while its
 * token is still current, so a slow answer can never overwrite a newer one.
 * The cleanup clears the interval and cancels the gate, so a late reply from a
 * previous connection can never touch the live account's state.
 *
 * `analyze` owns the `analyzing` flag end to end: it raises the flag, and its
 * own completion lowers it — the polling refresh never writes the flag, so a
 * tick landing mid-analysis cannot flicker it. A failed analysis records its
 * error code only while its token is still current, so a connection switch
 * cannot stamp the old account's failure onto the new account's state.
 * `setWatch` / `setStatus` take a token the same way and record their failure
 * code only while it is still current, then resolve, so a caller is never
 * left with an unhandled rejection and a stale failure never reaches the next
 * connection's state.
 *
 * `loadedOnce` records that a refresh has answered with success. The panel
 * body and the thread head's watch toggle only enter their first-load states
 * while it is false, so a later 60 s poll on an account with no watch rows or
 * issues never flashes the loading note again. A connection change resets it
 * with the rest of the snapshot.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { WechatIssue, WechatIssueCounts, WechatWatchSession } from "@pi-desktop/shared";
import { readWechatErrorCode } from "../wechat-api";
import { createRequestGate } from "./wechat-issues-request-gate";
import { wechatIssuesApi, type WechatIssuesApi } from "./wechat-issues-api";

export type WechatIssuesState = {
  sessions: WechatWatchSession[];
  issues: WechatIssue[];
  counts: WechatIssueCounts | null;
  loading: boolean;
  /** A refresh has answered with success; first-load states are over. */
  loadedOnce: boolean;
  analyzing: boolean;
  errorCode: string | null;
};

const EMPTY: WechatIssuesState = { sessions: [], issues: [], counts: null, loading: false, loadedOnce: false, analyzing: false, errorCode: null };

export function useWechatIssues(options: {
  connectionKey: string;
  refreshMs?: number;
  api?: WechatIssuesApi;
  /** Load evidence rows with each poll; only the open issues panel needs them. */
  withEvidence?: boolean;
}) {
  const { connectionKey, refreshMs, api = wechatIssuesApi, withEvidence = true } = options;
  const [state, setState] = useState<WechatIssuesState>(EMPTY);
  const [gate] = useState(createRequestGate);
  const alive = useRef(false);
  const analysisSeq = useRef(0);
  // The interval reads the latest mode without restarting; the effect below
  // fetches once immediately when evidence becomes needed (panel opens).
  const withEvidenceRef = useRef(withEvidence);

  const refresh = useCallback(async () => {
    // A refresh started before mount or after unmount has no state to write.
    if (!alive.current) return;
    const token = gate.begin();
    setState((prev) => ({ ...prev, loading: true }));
    try {
      const [list, watch] = await Promise.all([
        api.list({ includeEvidence: withEvidenceRef.current }),
        api.watchList(),
      ]);
      if (!alive.current || !gate.isCurrent(token)) return;
      // Never touches `analyzing`: that flag belongs to `analyze` alone.
      setState((prev) => ({
        ...prev,
        sessions: watch.sessions,
        issues: list.issues,
        counts: list.counts,
        loading: false,
        loadedOnce: true,
        errorCode: null,
      }));
    } catch (error) {
      if (!alive.current || !gate.isCurrent(token)) return;
      setState((prev) => ({ ...prev, loading: false, errorCode: readWechatErrorCode(error) }));
    }
  }, [api, gate]);

  useEffect(() => {
    alive.current = true;
    setState(EMPTY);
    void refresh();
    const handle = setInterval(refresh, refreshMs ?? 60_000);
    return () => {
      clearInterval(handle);
      alive.current = false;
      gate.cancel();
    };
  }, [connectionKey, gate, refresh, refreshMs]);

  useEffect(() => {
    withEvidenceRef.current = withEvidence;
    // Opening the issues panel swaps a badge-only poll for the full rows
    // immediately instead of waiting for the next interval tick.
    if (withEvidence && alive.current) void refresh();
  }, [withEvidence, refresh]);

  const analyze = useCallback(async (sessionId: string, sessionTitle: string) => {
    if (!alive.current) return;
    const token = gate.begin();
    const analysis = analysisSeq.current + 1;
    analysisSeq.current = analysis;
    setState((prev) => ({ ...prev, analyzing: true }));
    try {
      await api.analyze({ sessionId, sessionTitle });
      await refresh();
    } catch (error) {
      if (alive.current && gate.isCurrent(token)) {
        setState((prev) => ({ ...prev, errorCode: readWechatErrorCode(error) }));
      }
    } finally {
      if (alive.current && analysisSeq.current === analysis) {
        setState((prev) => ({ ...prev, analyzing: false }));
      }
    }
  }, [api, gate, refresh]);

  const setWatch = useCallback(async (sessionId: string, sessionTitle: string, watched: boolean) => {
    const token = gate.begin();
    try {
      await api.setWatch({ sessionId, sessionTitle, watched });
    } catch (error) {
      if (alive.current && gate.isCurrent(token)) setState((prev) => ({ ...prev, errorCode: readWechatErrorCode(error) }));
      return;
    }
    await refresh();
  }, [api, gate, refresh]);

  const setStatus = useCallback(async (issueId: string, status: "open" | "done" | "archived") => {
    const token = gate.begin();
    try {
      await api.setStatus({ issueId, status });
    } catch (error) {
      if (alive.current && gate.isCurrent(token)) setState((prev) => ({ ...prev, errorCode: readWechatErrorCode(error) }));
      return;
    }
    await refresh();
  }, [api, gate, refresh]);

  return { state, refresh, analyze, setWatch, setStatus };
}
