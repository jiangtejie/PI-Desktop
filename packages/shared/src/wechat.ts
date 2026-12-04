/** P0 spike contracts for the fixture WeChat data service. */

export type WechatSessionKind = "group" | "direct" | "official";

export type WechatSessionSummary = {
  id: string;
  title: string;
  kind: WechatSessionKind;
  unread: number;
  lastMessageAt: number;
};

export type WechatSessionPage = {
  sessions: WechatSessionSummary[];
  nextCursor: string | null;
};

export type WechatMessageSummary = {
  id: string;
  sessionId: string;
  sender: string;
  kind: "text";
  text: string;
  createdAt: number;
};

export type WechatMessagePage = {
  messages: WechatMessageSummary[];
  nextCursor: string | null;
};
