/**
 * Polling binding for the WeChat smart-issue client.
 *
 * One hook instance per connection: the mount effect resets the snapshot,
 * fetches once, and polls every `refreshMs` (60 s by default). A monotonic
 * generation counter drops every answer a newer refresh, a connection
 * switch, or unmount superseded, and the cleanup clears the interval and
 * invalidates the generation, so a late reply from a previous connection
 * can never overwrite the live rows.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { WechatIssue, WechatIssueCounts, WechatWatchSession } from "@pi-desktop/shared";
import { readWechatErrorCode } from "../wechat-api";
import { wechatIssuesApi, type WechatIssuesApi } from "./wechat-issues-api";

export type WechatIssuesState = {
  sessions: WechatWatchSession[];
  issues: WechatIssue[];
  counts: WechatIssueCounts | null;
  loading: boolean;
  analyzing: boolean;
  errorCode: string | null;
};

const EMPTY: WechatIssuesState = { sessions: [], issues: [], counts: null, loading: false, analyzing: false, errorCode: null };

export function useWechatIssues(options: { connectionKey: string; refreshMs?: number; api?: WechatIssuesApi }) {
  const { connectionKey, refreshMs, api = wechatIssuesApi } = options;
  const [state, setState] = useState<WechatIssuesState>(EMPTY);
  const generation = useRef(0);
  const alive = useRef(false);

  const refresh = useCallback(async () => {
    // A refresh started before mount or after unmount has no state to write.
    if (!alive.current) return;
    const run = generation.current + 1;
    generation.current = run;
    setState((prev) => ({ ...prev, loading: true }));
    try {
      const [list, watch] = await Promise.all([api.list({}), api.watchList()]);
      if (!alive.current || generation.current !== run) return;
      setState({ sessions: watch.sessions, issues: list.issues, counts: list.counts, loading: false, analyzing: false, errorCode: null });
    } catch (error) {
      if (!alive.current || generation.current !== run) return;
      setState((prev) => ({ ...prev, loading: false, analyzing: false, errorCode: readWechatErrorCode(error) }));
    }
  }, [api]);

  useEffect(() => {
    alive.current = true;
    setState(EMPTY);
    void refresh();
    const handle = setInterval(refresh, refreshMs ?? 60_000);
    return () => {
      clearInterval(handle);
      alive.current = false;
      generation.current += 1;
    };
  }, [connectionKey, refresh, refreshMs]);

  const analyze = useCallback(async (sessionId: string, sessionTitle: string) => {
    setState((prev) => ({ ...prev, analyzing: true }));
    try {
      await api.analyze({ sessionId, sessionTitle });
      await refresh();
    } catch (error) {
      if (!alive.current) return;
      setState((prev) => ({ ...prev, analyzing: false, errorCode: readWechatErrorCode(error) }));
    }
  }, [api, refresh]);

  const setWatch = useCallback(async (sessionId: string, sessionTitle: string, watched: boolean) => {
    await api.setWatch({ sessionId, sessionTitle, watched });
    await refresh();
  }, [api, refresh]);

  const setStatus = useCallback(async (issueId: string, status: "open" | "done" | "archived") => {
    await api.setStatus({ issueId, status });
    await refresh();
  }, [api, refresh]);

  return { state, refresh, analyze, setWatch, setStatus };
}
