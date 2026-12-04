/** P0 spike contracts for the fixture WeChat data service. */

export type WechatSessionKind = "group" | "direct" | "official";

export type WechatSessionSummary = {
  id: string;
  title: string;
  kind: WechatSessionKind;
  unread: number;
  lastMessageAt: number;
};

export type WechatKeyLayer = "passphrase" | "db-keys" | "none";

export type WechatKeyCoverage = {
  layer: WechatKeyLayer;
  matched: number;
  total: number;
  missing: string[];
  invalid: string[];
  skipped: string[];
  required: { session: boolean; contact: boolean; message: boolean };
  ok: boolean;
  partial: boolean;
};

export type WechatKeyStatus = {
  mode: "real" | "fixture";
  configured: boolean;
  keyRingVersion?: number;
  coverage?: WechatKeyCoverage;
};

export type WechatSessionPage = {
  sessions: WechatSessionSummary[];
  coverage?: WechatKeyCoverage;
  nextCursor: string | null;
};

export type WechatMessageKind = "text" | "image" | "voice" | "video" | "file" | "other";

export type WechatMessageSummary = {
  id: string;
  sessionId: string;
  sender: string;
  kind: WechatMessageKind;
  text: string;
  createdAt: number;
  timeText?: string;
  mediaId?: string | null;
  mediaKind?: "image" | "voice" | "video" | null;
};

export type WechatMediaResult = {
  kind: "image" | "voice" | "video";
  mime: string;
  bytes: number;
  version?: number;
  tierCount?: number;
  sourceBytes?: number;
  dataUrl: string;
};

export type WechatMessagePage = {
  messages: WechatMessageSummary[];
  coverage?: WechatKeyCoverage;
  nextCursor: string | null;
};
