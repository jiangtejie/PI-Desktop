/**
 * P1-A WeChat data-path contracts (ADR 0349).
 *
 * Shared by host-core's native WeChat tool family, the Electron Main
 * connection controller and tools executor, and the Settings -> WeChat
 * renderer. Key material never crosses this surface: the Settings renderer
 * receives connection status and metadata only (key counts, versions, and
 * coverage). Bounded message text is confined to the model-facing tool
 * payload described in the P1-A data-path spec; no key value is returned to
 * the renderer or the model.
 */

export type WechatSessionKind = "group" | "direct" | "official";

export type WechatSessionSummary = {
  id: string;
  title: string;
  kind: WechatSessionKind;
  unread: number;
  lastMessageAt: number;
  /**
   * Bounded preview of the conversation's last message for the session row.
   * Absent when the data source does not retain a summary (fixture reads).
   */
  lastMessagePreview?: string;
  /** Display name of the last message's sender, when the source reports it. */
  lastSender?: string;
  /**
   * Direction of the conversation's last message. Filled only when the caller
   * asks for it (`sessions.list` with `includeLastDirection`); absent when the
   * thread could not be read, so the renderer never guesses a direction.
   */
  lastMessageIsSend?: boolean;
  /** Kind of the conversation's last message under the same opt-in. */
  lastMessageKind?: WechatMessageKind;
  /**
   * Semantic of the conversation's last message when it is system/forward/
   * app/sticker; absent for a plain text or media reply.
   */
  lastMessageSemantic?: WechatMessageSemantic;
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

/**
 * Data-service capability booleans for the admin self-check. `null` means the
 * probe did not run or did not answer; no path, message body, or key material
 * is part of this shape.
 */
export type WechatDataDiagnostics = {
  fts: boolean | null;
  mediaRoot: boolean | null;
  ffmpeg: boolean | null;
};

export type WechatSessionPage = {
  sessions: WechatSessionSummary[];
  coverage?: WechatKeyCoverage;
  nextCursor: string | null;
};

/** P2-1a: the bounded text export formats. */
export type WechatExportFormat = "markdown" | "json" | "csv";

export type WechatConversationExportRequest = {
  sessionId: string;
  sessionTitle: string;
  sessionKind?: WechatSessionKind;
  format: WechatExportFormat;
};

export type WechatConversationExportResult =
  | {
      status: "saved";
      format: WechatExportFormat;
      messageCount: number;
      fileName: string;
      /** The file is written; the audit row could not be appended. */
      auditFailed?: true;
    }
  | { status: "canceled" };

/** P3-1a: a self-contained HTML archive with local media, saved as one ZIP. */
export type WechatConversationArchiveRequest = {
  sessionId: string;
  sessionTitle: string;
  sessionKind?: WechatSessionKind;
  /** Quick export: skip every media/avatar resource; keep message metadata. */
  textOnly?: boolean;
};

export type WechatConversationArchiveResult =
  | {
      status: "saved";
      format: "html";
      messageCount: number;
      assetCount: number;
      skippedCount: number;
      /** Deliberately excluded resources (the text-only preset). */
      excludedCount: number;
      fileName: string;
      /** The file is written; the audit row could not be appended. */
      auditFailed?: true;
    }
  | { status: "canceled" };

/** P2-1b: the Data page exports its current operator scope. */
export type WechatAuditExportRequest = {
  operatorId?: string;
  format: WechatExportFormat;
};

export type WechatAuditExportResult =
  | {
      status: "saved";
      format: WechatExportFormat;
      rowCount: number;
      fileName: string;
      /** The file is written; the audit row could not be appended. */
      auditFailed?: true;
    }
  | { status: "canceled" };

/** P2-1c: the read-only issue ledger, all conversations. */
export type WechatIssueExportRequest = {
  format: WechatExportFormat;
};

export type WechatIssueExportResult =
  | {
      status: "saved";
      format: WechatExportFormat;
      issueCount: number;
      fileName: string;
      /** The file is written; the audit row could not be appended. */
      auditFailed?: true;
    }
  | { status: "canceled" };

/**
 * D1 contacts: bounded contact metadata for the Customers page. The summary
 * carries no description, avatar URL, database path, or key material.
 */
export type WechatContactKind = "direct" | "group" | "official";

export type WechatContactSummary = {
  id: string;
  username: string;
  displayName: string;
  remark?: string;
  nickname?: string;
  alias?: string;
  /** Derived from the contact row's local type/username when available. */
  kind?: WechatContactKind;
  /** A-Z or "#" from WeChat's own pinyin initial; drives letter sections. */
  sortLetter?: string;
  /** Pinyin/full sort key when the contact row carries one; else the title. */
  sortKey?: string;
};

/**
 * One locally cached contact avatar, read from the account's head_image
 * database. The service never fetches a remote URL and never returns a path;
 * the renderer gets a bounded data URL or null and falls back to a monogram.
 */
export type WechatContactAvatar = {
  mime: "image/jpeg" | "image/png" | "image/gif" | "image/webp";
  bytes: number;
  dataUrl: string;
};

export type WechatContactAvatarPage = {
  avatar: WechatContactAvatar | null;
};

export type WechatContactPage = {
  contacts: WechatContactSummary[];
  coverage?: WechatKeyCoverage;
  nextCursor: null;
};

export type WechatContactsQuery = { query?: string; limit?: number };

export type WechatMessageKind = "text" | "image" | "voice" | "video" | "file" | "other";

/**
 * One official-account/link app message parsed from the raw appmsg XML: the
 * title and the body stay separate instead of one flattened `[链接] title ·
 * description` line, so a notice with its own line structure reads as a card.
 * Only link cards (appmsg type 5/49) carry one.
 */
export type WechatMessageCard = {
  title: string;
  description?: string;
};

/**
 * A file-transfer app message: the visible name plus whatever the appmsg XML
 * declares. Fields stay absent when the payload does not carry them.
 */
export type WechatMessageFile = {
  name: string;
  extension?: string;
  sizeBytes?: number;
};

/** The quoted message a reply points at; text is flattened, never raw XML. */
export type WechatMessageQuote = {
  sender: string;
  text: string;
};

/**
 * One merged-forward card at its first level. `preview` holds up to three
 * bounded first-level entries; nested records are not expanded.
 */
export type WechatMessageForward = {
  title?: string;
  count: number;
  preview: string[];
};

export type WechatMessageAppType =
  | "transfer"
  | "red_packet"
  | "mini_program"
  | "live"
  | "video_channel";

/** One local-only app card (transfer, red packet, mini program, live). */
export type WechatMessageApp = {
  type: WechatMessageAppType;
  title?: string;
  description?: string;
};

/** A system event such as revoke, pat, or a group notice. */
export type WechatMessageSystem = {
  text: string;
};

/** A sticker/emoji row; this batch labels it without decoding an asset. */
export type WechatMessageSticker = {
  animated: boolean;
};

/** The semantic kind of a conversation's last message for preview labels. */
export type WechatMessageSemantic = "system" | "forward" | "app" | "sticker";

export type WechatMessageSummary = {
  id: string;
  sessionId: string;
  sender: string;
  /**
   * Raw sender username (wxid or group member id) for the local head-image
   * avatar lookup. Absent on fixture reads and rows without an identity.
   */
  senderUsername?: string;
  kind: WechatMessageKind;
  text: string;
  createdAt: number;
  timeText?: string;
  mediaId?: string | null;
  mediaKind?: "image" | "voice" | "video" | null;
  /**
   * True when the connected account itself sent the message. Absent when the
   * source cannot tell the direction, so a renderer never guesses.
   */
  isSend?: boolean;
  /** Present for link/app cards; the row renders it instead of `text`. */
  card?: WechatMessageCard;
  /** Present for file transfers; the row renders a file card instead of text. */
  file?: WechatMessageFile;
  /** Present when this message replies to another; the row renders it above `text`. */
  quote?: WechatMessageQuote;
  /** Present for a merged-forward card; nested records stay unexpanded. */
  forward?: WechatMessageForward;
  /** Present for a transfer/red-packet/mini-program/live card. */
  app?: WechatMessageApp;
  /** Present for a system event; the row renders a centered notice. */
  system?: WechatMessageSystem;
  /** Present for a sticker/emoji; this batch shows a label, not the asset. */
  sticker?: WechatMessageSticker;
  /**
   * Flat, bounded semantic text for AI tools and other non-rich consumers:
   * it prefixes quote/forward/app/system/sticker context and never carries
   * raw XML. The renderer prefers the structured fields above.
   */
  displayText?: string;
  /** Declared video playback length in whole seconds, when the row carries one. */
  videoDurationSec?: number;
};

export type WechatImageTier = "hd" | "orig" | "thumb";
export type WechatImageDegradedReason = "ffmpeg-missing" | "hevc-decode-failed";

export type WechatMediaResult = {
  kind: "image" | "voice" | "video";
  mime: string;
  bytes: number;
  version?: number;
  tierCount?: number;
  sourceBytes?: number;
  /** Which cached copy this payload came from; absent for non-image results. */
  tier?: WechatImageTier;
  /** Present when a better cached copy existed but could not be decoded. */
  degradedReason?: WechatImageDegradedReason;
  dataUrl: string;
};

/**
 * P1-B-5: the renderer's view of one cached video (ADR 0350). The video row
 * plays the URL through the privileged `pi-wechat-media` scheme; no file
 * bytes and no account path cross the channel.
 */
export type WechatVideoResult = {
  kind: "video";
  mime: "video/mp4";
  bytes: number;
  expiresAt: number;
  /** pi-wechat-media://<32 hex>; never a filesystem path. */
  url: string;
  /**
   * Optional cached-thumbnail data URL (jpeg/png/webp, bounded) shown as the
   * poster until playback starts. Absent when no readable thumbnail exists.
   */
  posterDataUrl?: string;
};

export type WechatMessagePage = {
  messages: WechatMessageSummary[];
  coverage?: WechatKeyCoverage;
  nextCursor: string | null;
  /**
   * Present only for a focus read (`messages.list` with `focusAt`): the id
   * of the mapped message closest to the requested moment. The renderer
   * scrolls to and highlights this row; null means the window is empty.
   */
  focusMessageId?: string | null;
};

export const WECHAT_ISSUE_TYPES = [
  "complaint", "aftersales", "logistics", "price", "inquiry", "suggestion", "other",
] as const;
export type WechatIssueType = (typeof WECHAT_ISSUE_TYPES)[number];

/**
 * Outbound guard defaults shared by the Main send policy and the settings
 * rows, so the UI never shows a fallback the guards would not use.
 */
export const WECHAT_SEND_POLICY_DEFAULTS = {
  dailyLimit: 200,
  burstMax: 3,
  burstWindowMs: 90_000,
  duplicateMax: 20,
  duplicateWindowMs: 24 * 60 * 60 * 1000,
} as const;

/** One outbound body's hard cap, shared by Main's validator and the composer. */
export const WECHAT_SEND_TEXT_MAX = 2_000;

export type WechatIssueStatus = "open" | "done" | "stalled" | "archived";
export function isWechatIssueStatus(value: unknown): value is WechatIssueStatus {
  return value === "open" || value === "done" || value === "stalled" || value === "archived";
}

export type WechatIssueEvidence = {
  messageId: string;
  role: "anchor" | "evidence";
  sender: string;
  snippet: string;
  createdAt: number;
};

export type WechatIssue = {
  id: string;
  sessionId: string;
  sessionTitle: string;
  type: WechatIssueType;
  title: string;
  summary: string;
  status: WechatIssueStatus;
  doubt: boolean;
  severity?: "high" | "normal" | "low";
  customers: string[];
  anchorMessageId: string;
  anchorAt: number;
  followUp: boolean;
  followUpAt?: number;
  autoDone: boolean;
  reopenCount: number;
  resolvedAt?: number;
  createdAt: number;
  updatedAt: number;
  evidence: WechatIssueEvidence[];
};

export type WechatIssueCounts = {
  open: number;
  done: number;
  stalled: number;
  archived: number;
};

export type WechatWatchSession = {
  sessionId: string;
  sessionTitle: string;
  watched: boolean;
  watermarkMs: number;
  lastAnalyzedAt?: number;
  lastMethod?: "llm" | "rule";
  lastError?: string;
  lastCoverage?: "truncated";
};

export type WechatIssueSettings = {
  enabled?: boolean;
  providerId?: string;
  modelId?: string;
  autoCloseHours?: number;
  stalledDays?: number;
};

/**
 * Phase A team console identity. Host-core owns the operator directory (schema
 * v38); Main owns the on-shift session and every role decision. Hash material
 * never crosses this surface: a summary says only whether a PIN is
 * configured, and the session exposes `adminUnlocked` and `expiresAt` as its
 * only renderer-visible truth.
 */
export type WechatOperatorRole = "admin" | "operator";

export type WechatOperatorSummary = {
  id: string;
  name: string;
  role: WechatOperatorRole;
  disabled: boolean;
  /** True when the operator has a PIN; the gate asks only when true. */
  hasPin: boolean;
};

export type WechatOperatorSession = {
  operatorId: string;
  name: string;
  role: WechatOperatorRole;
  /** True inside the admin PIN window; Main re-checks it on every admin call. */
  adminUnlocked: boolean;
  /** Epoch ms when the idle lock returns the workstation to operator selection. */
  expiresAt: number;
};

export type WechatOperatorList = {
  operators: WechatOperatorSummary[];
  /** Null while locked; the operator selection screen reads it. */
  session: WechatOperatorSession | null;
};

/** One audit ledger row; the payload detail stays Main-side in Phase A. */
export type WechatAuditRow = {
  id: number;
  kind: string;
  operatorId: string | null;
  conversationId: string | null;
  messageId: string | null;
  decisionId: string | null;
  status: string;
  reasonCode: string | null;
  createdAt: number;
};

export function normalizeWechatIssueSettings(value: unknown): WechatIssueSettings {
  if (typeof value !== "object" || value === null) return { enabled: false };
  const raw = value as Record<string, unknown>;
  const out: WechatIssueSettings = { enabled: raw.enabled === true };
  if (typeof raw.providerId === "string" && raw.providerId.length > 0) out.providerId = raw.providerId;
  if (typeof raw.modelId === "string" && raw.modelId.length > 0) out.modelId = raw.modelId;
  if (typeof raw.autoCloseHours === "number" && Number.isFinite(raw.autoCloseHours) && raw.autoCloseHours > 0) {
    out.autoCloseHours = Math.min(24 * 30, Math.floor(raw.autoCloseHours));
  }
  if (typeof raw.stalledDays === "number" && Number.isFinite(raw.stalledDays) && raw.stalledDays > 0) {
    out.stalledDays = Math.min(365, Math.floor(raw.stalledDays));
  }
  return out;
}

/** Read-only query for the issue engine; Main-facing, not a renderer channel. */
export type WechatMessagesSinceQuery = { sessionId: string; sinceMs: number; limit?: number };
export type WechatMessagesSincePage = {
  messages: WechatMessageSummary[];
  truncated: boolean;
  nextCursor: null;
};

/**
 * D3: one message-body hit from WeChat's FTS index. `sessionId` is the raw
 * session id that `sessions.list` also returns, so selecting a hit can open
 * that thread; `snippet` is bounded message text (<= 200 chars). Message
 * search has no cursor in this slice.
 */
export type WechatMessageSearchHit = {
  sessionId: string;
  sessionTitle: string;
  sender: string;
  snippet: string;
  createdAt: number;
};

export type WechatMessageSearchPage = {
  messages: WechatMessageSearchHit[];
  coverage?: WechatKeyCoverage;
  nextCursor: null;
};

/** P1-A: host-owned connection surface, independent of the P0 spike channels. */

export type WechatConnectionState =
  | "disconnected"
  | "verifying"
  | "connected"
  | "error";

export type WechatConnectionConfig = {
  version: 1;
  dataRoot: string;
  consentedAt: string;
  keyRingSecretRef: string;
  imageKeysSecretRef: string | null;
  secretBackend: "file_fallback";
};

export type WechatKeyImportMeta = {
  version: number;
  keyCount: number;
};

export type WechatKeyProviderRef = {
  id: string;
  version: string;
  wechatVersion: string | null;
};

export type WechatKeyAcquisitionMeta = {
  version: number;
  keyCount: number;
  coverage: WechatKeyCoverage;
  provider: WechatKeyProviderRef;
  candidates: number;
  versionUnknown: boolean;
  /** True when an optional local helper supplied image keys for staging. */
  imageKeys?: boolean;
};

export type WechatToolName =
  | "wechat_list_sessions"
  | "wechat_get_messages"
  | "wechat_list_contacts"
  | "wechat_search_messages"
  | "wechat_get_media";

export type WechatToolErrorCode =
  | "WECHAT_NOT_CONNECTED"
  | "WECHAT_KEY_INVALID"
  | "WECHAT_KEY_PARTIAL"
  | "WECHAT_DB_UNSUPPORTED"
  | "WECHAT_DB_BUSY"
  | "WECHAT_INDEX_NOT_READY"
  | "WECHAT_MEDIA_UNAVAILABLE"
  | "WECHAT_MEDIA_UNSUPPORTED"
  | "WECHAT_IMAGE_KEY_REQUIRED"
  | "WECHAT_PERMISSION_DENIED"
  | "WECHAT_SECRET_UNAVAILABLE"
  | "WECHAT_RESTARTING"
  | "WECHAT_TIMEOUT"
  | "WECHAT_CONNECTION_INVALID"
  | "WECHAT_UNSUPPORTED"
  | "KEY_PROVIDER_UNSUPPORTED"
  | "KEY_PROVIDER_PROBE_FAILED"
  | "KEY_PROVIDER_ACQUIRE_FAILED"
  | "KEY_PROVIDER_TIMEOUT"
  | "KEY_PROVIDER_CANCELLED"
  | "KEY_PROVIDER_INVALID_MANIFEST"
  | "KEY_PROVIDER_VERIFICATION_FAILED";

export type WechatConnectionStatus = {
  state: WechatConnectionState;
  configured: boolean;
  platformSupported: boolean;
  dataRoot?: string;
  consentedAt?: string;
  keyRingVersion?: number;
  coverage?: WechatKeyCoverage;
  hasImageKeys?: boolean;
  secretBackend?: "file_fallback";
  errorCode?: WechatToolErrorCode;
};

/**
 * One account folder discovered under the default WeChat data root. `id` is
 * the folder name (never a renderer-supplied path); Main resolves it back to
 * the discovered path when the dropdown selection is staged.
 */
export type WechatRootOption = {
  id: string;
  label: string;
  path: string;
};

export type WechatRootList = {
  /** `Documents/xwechat_files` when that folder exists; else null. */
  baseRoot: string | null;
  roots: WechatRootOption[];
};
