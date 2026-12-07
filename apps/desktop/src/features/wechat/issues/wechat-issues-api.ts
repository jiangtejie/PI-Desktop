/**
 * Typed renderer access to the WeChat smart-issue channels.
 *
 * Every call goes through the sender-asserted issue channels and `invokeWechat`;
 * Main derives the account key from the live connection, so this client never
 * sends one, never reads host state directly, and never touches the bridge
 * outside `invokeWechat`. Components go through this module so the channel
 * names, request shapes, and result unwrapping live in one place.
 */
import {
  IPC,
  type WechatIssue,
  type WechatIssueCounts,
  type WechatIssueStatus,
  type WechatWatchSession,
} from "@pi-desktop/shared";
import { invokeWechat } from "../wechat-api";

export type WechatIssuesListQuery = {
  sessionId?: string;
  statuses?: WechatIssueStatus[];
  limit?: number;
  /** Omit evidence rows for badge-only polling; the panel asks for them when open. */
  includeEvidence?: boolean;
};
export type WechatIssuesListResult = { issues: WechatIssue[]; counts: WechatIssueCounts };
export type WechatIssuesApi = {
  list(query?: WechatIssuesListQuery): Promise<WechatIssuesListResult>;
  watchList(): Promise<{ sessions: WechatWatchSession[] }>;
  setWatch(input: { sessionId: string; sessionTitle: string; watched: boolean }): Promise<{ session: WechatWatchSession | null }>;
  setStatus(input: { issueId: string; status: "open" | "done" | "archived" }): Promise<{ issue: WechatIssue | null }>;
  analyze(input: { sessionId: string; sessionTitle: string }): Promise<unknown>;
};

export const wechatIssuesApi: WechatIssuesApi = {
  list: (query = {}) => invokeWechat(IPC.invoke.wechatIssuesList, query),
  watchList: () => invokeWechat(IPC.invoke.wechatIssuesWatchList),
  setWatch: (input) => invokeWechat(IPC.invoke.wechatIssuesWatchSet, input),
  setStatus: (input) => invokeWechat(IPC.invoke.wechatIssuesSetStatus, input),
  analyze: (input) => invokeWechat(IPC.invoke.wechatIssuesAnalyze, input),
};
