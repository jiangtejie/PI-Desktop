import { basename, join } from "node:path";
import type {
  WechatConversationArchiveRequest,
  WechatConversationArchiveResult,
  WechatMessageSummary,
} from "@pi-desktop/shared";
import {
  WECHAT_EXPORT_MESSAGE_LIMIT,
  exportZipFileName,
  readWechatExportMessages,
  type WechatExportFileDeps,
} from "./wechat-export";

/**
 * Self-contained conversation HTML archive (P3-1a).
 *
 * One conversation's latest bounded window becomes an offline viewer plus the
 * locally cached images/voices/videos and sender avatars, packaged as a single
 * ZIP. Media is best-effort: a missing, keyless, oversized, or over-budget
 * resource is recorded in the manifest and rendered as a placeholder — it
 * never fails the archive. No network, no WeChat automation, and no path or
 * key material crosses into the HTML or the manifest.
 */

export const WECHAT_ARCHIVE_TOTAL_BYTES = 200 * 1024 * 1024;
export const WECHAT_ARCHIVE_AVATAR_LIMIT = 100;
export const WECHAT_ARCHIVE_SCHEMA_VERSION = 1;

export type WechatArchiveMedia = { mime: string; bytes: Uint8Array };

export type WechatArchiveFile = { path: string; data: string | Uint8Array };

export type WechatArchiveResourceStatus = "saved" | "missing" | "skipped";

export type WechatArchiveResource = {
  messageId: string;
  kind: "image" | "voice" | "video";
  status: WechatArchiveResourceStatus;
  reason?: string;
  path?: string;
  mime?: string;
  bytes?: number;
};

export type WechatArchiveAvatar = {
  username: string;
  status: "saved" | "missing";
  path?: string;
  mime?: string;
};

export type WechatArchiveDocument = {
  session: { id: string; title: string; kind?: string };
  messages: WechatMessageSummary[];
  exportedAt: number;
  appVersion: string;
  assets: Map<string, { path: string; mime: string }>;
  avatars: Map<string, { path: string }>;
  resources: WechatArchiveResource[];
  avatarResources: WechatArchiveAvatar[];
};

export type WechatConversationArchiveDeps = WechatExportFileDeps & {
  /** Main's unlocked-admin gate; runs before any conversation read. */
  requireAdmin(): Promise<{ operatorId: string }>;
  readMessages(params: { sessionId: string; limit: number }): Promise<unknown>;
  /** Image/voice come from the data service; video is the validated cache. */
  readMedia(params: {
    mediaId: string;
    kind: "image" | "voice" | "video";
    /** Remaining archive budget; a video larger than this is skipped unread. */
    maxBytes: number;
  }): Promise<WechatArchiveMedia | null>;
  readAvatar(username: string): Promise<WechatArchiveMedia | null>;
  zip(files: WechatArchiveFile[]): Promise<Uint8Array>;
  appVersion: string;
  now?: () => number;
  /** Test seam for the archive media budget; production uses the constant. */
  maxTotalBytes?: number;
};

export type WechatConversationArchive = {
  export(
    request: WechatConversationArchiveRequest,
  ): Promise<WechatConversationArchiveResult>;
};

function archiveError(code: string, message: string): Error {
  return Object.assign(new Error(message), { errorCode: code, code });
}

function errorCode(error: unknown, fallback: string): string {
  if (typeof error !== "object" || error === null) return fallback;
  const code = (error as { errorCode?: unknown; code?: unknown }).errorCode ??
    (error as { code?: unknown }).code;
  return typeof code === "string" && /^WECHAT_[A-Z0-9_]+$/.test(code)
    ? code
    : fallback;
}

function extensionForMime(mime: string): string {
  switch (mime) {
    case "image/jpeg":
      return ".jpg";
    case "image/png":
      return ".png";
    case "image/gif":
      return ".gif";
    case "image/webp":
      return ".webp";
    case "audio/wav":
      return ".wav";
    case "audio/mpeg":
      return ".mp3";
    case "video/mp4":
      return ".mp4";
    default:
      return ".bin";
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function formatSize(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Number.isInteger(kb) ? kb : kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  return Array.from(parts[0]).slice(0, 2).join("").toUpperCase();
}

/**
 * Flat, bounded text for the client-side search index. It mirrors the rich
 * renderer's semantics and never echoes raw appmsg XML.
 */
function searchText(message: WechatMessageSummary): string {
  const parts: string[] = [message.sender];
  if (message.system) parts.push(message.system.text);
  if (message.quote) parts.push(message.quote.sender, message.quote.text);
  if (message.forward) {
    parts.push(message.forward.title ?? "", message.forward.preview.join(" "));
  }
  if (message.app) {
    parts.push(message.app.title ?? "", message.app.description ?? "");
  }
  if (message.card) {
    parts.push(message.card.title, message.card.description ?? "");
  }
  if (message.file) parts.push(message.file.name);
  if (message.sticker) parts.push("sticker");
  if (!message.card && !message.file && !message.system) {
    parts.push(message.displayText ?? message.text);
  }
  return oneLine(parts.join(" "));
}

function mediaMarkup(
  message: WechatMessageSummary,
  asset: { path: string; mime: string } | undefined,
  resource: WechatArchiveResource | undefined,
): string {
  const excluded =
    resource?.status === "skipped" &&
    resource.reason === "WECHAT_ARCHIVE_EXCLUDED";
  const missing = (label: string): string =>
    excluded
      ? `<div class="media-missing">${label} excluded from this archive</div>`
      : `<div class="media-missing">${label} not cached locally</div>`;
  if (message.kind === "image") {
    return asset
      ? `<img class="media image" src="${escapeHtml(asset.path)}" alt="image" loading="lazy">`
      : missing("Image");
  }
  if (message.kind === "voice") {
    return asset
      ? `<audio class="media" controls preload="none" src="${escapeHtml(asset.path)}"></audio>`
      : missing("Voice");
  }
  if (message.kind === "video") {
    return asset
      ? `<video class="media" controls preload="metadata" src="${escapeHtml(asset.path)}"></video>`
      : missing("Video");
  }
  return "";
}

function bubbleMarkup(
  message: WechatMessageSummary,
  asset: { path: string; mime: string } | undefined,
  resource: WechatArchiveResource | undefined,
): string {
  if (message.system) {
    return `<div class="system">${escapeHtml(message.system.text)}</div>`;
  }
  const parts: string[] = [];
  if (message.quote) {
    parts.push(
      `<blockquote><span class="quote-sender">${escapeHtml(message.quote.sender)}</span>${escapeHtml(message.quote.text)}</blockquote>`,
    );
  }
  if (message.forward) {
    const title = message.forward.title
      ? `<div class="card-title">${escapeHtml(message.forward.title)}</div>`
      : "";
    const preview = message.forward.preview
      .map((entry) => `<li>${escapeHtml(entry)}</li>`)
      .join("");
    parts.push(
      `<div class="card"><span class="tag">Forward · ${message.forward.count}</span>${title}${preview ? `<ul>${preview}</ul>` : ""}</div>`,
    );
  }
  if (message.app) {
    const detail = [message.app.title, message.app.description]
      .filter(Boolean)
      .map((value) => escapeHtml(value as string))
      .join(" · ");
    parts.push(
      `<div class="card"><span class="tag">${escapeHtml(message.app.type)}</span>${detail}</div>`,
    );
  }
  if (message.card) {
    const description = message.card.description
      ? `<p>${escapeHtml(message.card.description)}</p>`
      : "";
    parts.push(
      `<div class="card"><span class="tag">Link</span><div class="card-title">${escapeHtml(message.card.title)}</div>${description}</div>`,
    );
  }
  if (message.file) {
    const size = formatSize(message.file.sizeBytes);
    parts.push(
      `<div class="card"><span class="tag">File</span>${escapeHtml(message.file.name)}${size ? ` · ${size}` : ""}<span class="muted">Content not included</span></div>`,
    );
  }
  if (message.sticker) {
    parts.push(`<span class="tag">Sticker</span>`);
  }
  const media = mediaMarkup(message, asset, resource);
  if (media) parts.push(media);
  if (
    !message.card &&
    !message.file &&
    !message.system &&
    !message.sticker &&
    !message.forward &&
    !message.app &&
    !message.quote
  ) {
    const text = (message.displayText ?? message.text).trim();
    if (text !== "") parts.push(`<div class="text">${escapeHtml(text)}</div>`);
  }
  if (message.quote) {
    const reply = message.text.trim();
    if (reply !== "") parts.push(`<div class="text">${escapeHtml(reply)}</div>`);
  }
  return parts.join("");
}

export function formatWechatArchiveHtml(document: WechatArchiveDocument): string {
  const resources = new Map(
    document.resources.map((resource) => [resource.messageId, resource]),
  );
  const rows = document.messages
    .map((message) => {
      const asset = document.assets.get(message.id);
      const resource = resources.get(message.id);
      const avatar = message.senderUsername
        ? document.avatars.get(message.senderUsername)
        : undefined;
      const search = escapeHtml(searchText(message).toLowerCase());
      if (message.system) {
        return `<article class="row system" data-search="${search}">${bubbleMarkup(message, asset, resource)}</article>`;
      }
      const dir = message.isSend === true ? "out" : "in";
      const avatarMarkup = avatar
        ? `<img class="avatar" src="${escapeHtml(avatar.path)}" alt="">`
        : `<span class="avatar initials">${escapeHtml(initials(message.sender))}</span>`;
      return `<article class="row ${dir}" data-search="${search}">
  <div class="avatar-slot">${avatarMarkup}</div>
  <div class="stack">
    <div class="meta"><span class="sender">${escapeHtml(message.sender)}</span><time>${new Date(message.createdAt).toISOString()}</time></div>
    <div class="bubble">${bubbleMarkup(message, asset, resource)}</div>
  </div>
</article>`;
    })
    .join("\n");
  const excluded = document.resources.filter(
    (entry) =>
      entry.status === "skipped" &&
      entry.reason === "WECHAT_ARCHIVE_EXCLUDED",
  ).length;
  const saved = document.resources.filter((entry) => entry.status === "saved").length;
  const skipped = document.resources.filter(
    (entry) =>
      entry.status !== "saved" &&
      !(entry.status === "skipped" && entry.reason === "WECHAT_ARCHIVE_EXCLUDED"),
  ).length;
  const title = escapeHtml(document.session.title);
  const kind = document.session.kind
    ? ` · ${escapeHtml(document.session.kind)}`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · WeChat archive</title>
<style>
:root { color-scheme: light; }
* { box-sizing: border-box; }
body { margin: 0; background: #f4f5f7; color: #1d2129; font: 14px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif; }
header { position: sticky; top: 0; z-index: 2; padding: 18px 24px 14px; background: rgba(255,255,255,.94); border-bottom: 1px solid #e3e5e8; backdrop-filter: blur(8px); }
h1 { margin: 0 0 4px; font-size: 20px; }
.meta-line { color: #6b7280; font-size: 12px; }
#q { width: min(520px, 100%); margin-top: 12px; padding: 8px 12px; border: 1px solid #d6d9de; border-radius: 8px; font: inherit; }
main { max-width: 920px; margin: 0 auto; padding: 18px 16px 48px; }
.row { display: flex; gap: 10px; margin: 14px 0; align-items: flex-start; }
.row.out { flex-direction: row-reverse; }
.avatar-slot { flex: none; width: 34px; }
.avatar { width: 34px; height: 34px; border-radius: 8px; object-fit: cover; background: #e5e7eb; }
.avatar.initials { display: grid; place-items: center; color: #4b5563; font-size: 12px; font-weight: 600; }
.stack { max-width: min(78%, 680px); min-width: 0; }
.row.out .stack { text-align: right; }
.meta { margin-bottom: 3px; color: #8a919c; font-size: 11px; }
.meta .sender { margin-right: 8px; color: #5b6470; }
.bubble { display: inline-block; max-width: 100%; padding: 9px 12px; border: 1px solid #e3e5e8; border-radius: 12px; background: #fff; text-align: left; overflow-wrap: anywhere; }
.row.out .bubble { background: #e8f3ff; border-color: #cfe4fb; }
.text { white-space: pre-wrap; }
blockquote { margin: 0 0 6px; padding: 6px 8px; border-left: 3px solid #c9ced6; background: #f7f8fa; color: #5b6470; font-size: 12px; }
.quote-sender { display: block; font-weight: 600; }
.card { display: grid; gap: 4px; padding: 8px; border: 1px solid #e3e5e8; border-radius: 8px; background: #fafbfc; }
.card-title { font-weight: 600; }
.card ul { margin: 0; padding-left: 18px; color: #5b6470; font-size: 12px; }
.card p { margin: 0; color: #5b6470; font-size: 12px; }
.tag { width: fit-content; padding: 1px 6px; border-radius: 999px; background: #eef0f3; color: #5b6470; font-size: 11px; }
.media { display: block; max-width: 100%; max-height: 420px; margin-top: 6px; border-radius: 8px; }
.media-missing { margin-top: 6px; padding: 8px; border: 1px dashed #c9ced6; border-radius: 8px; color: #8a919c; font-size: 12px; }
.system { width: 100%; text-align: center; color: #8a919c; font-size: 12px; }
.system .system { display: inline-block; padding: 3px 10px; border-radius: 999px; background: #eef0f3; }
.muted { color: #8a919c; font-size: 11px; }
footer { max-width: 920px; margin: 0 auto; padding: 0 16px 32px; color: #8a919c; font-size: 11px; }
[hidden] { display: none !important; }
</style>
</head>
<body>
<header>
  <h1>${title}</h1>
  <div class="meta-line">${new Date(document.exportedAt).toISOString()} · ${document.messages.length} messages · ${saved} media saved · ${skipped} missing${excluded > 0 ? ` · ${excluded} excluded` : ""}${kind}</div>
  <input id="q" type="search" placeholder="Search sender or text" aria-label="Search sender or text">
</header>
<main>
${rows}
</main>
<footer>Local archive exported by PI. Media comes from this computer's WeChat cache; missing items are marked. No network access.</footer>
<script>
(function () {
  var input = document.getElementById('q');
  if (!input) return;
  input.addEventListener('input', function () {
    var query = input.value.trim().toLowerCase();
    document.querySelectorAll('main .row').forEach(function (row) {
      var haystack = row.getAttribute('data-search') || '';
      row.hidden = query !== '' && haystack.indexOf(query) === -1;
    });
  });
})();
</script>
</body>
</html>
`;
}

export function formatWechatArchiveManifest(
  document: WechatArchiveDocument,
): string {
  const excluded = document.resources.filter(
    (entry) =>
      entry.status === "skipped" &&
      entry.reason === "WECHAT_ARCHIVE_EXCLUDED",
  ).length;
  const payload = {
    schemaVersion: WECHAT_ARCHIVE_SCHEMA_VERSION,
    exportedAt: new Date(document.exportedAt).toISOString(),
    appVersion: document.appVersion,
    conversation: document.session,
    messageCount: document.messages.length,
    assets: {
      saved: document.resources.filter((entry) => entry.status === "saved")
        .length,
      missing: document.resources.filter(
        (entry) =>
          entry.status !== "saved" &&
          !(
            entry.status === "skipped" &&
            entry.reason === "WECHAT_ARCHIVE_EXCLUDED"
          ),
      ).length,
      excluded,
    },
    resources: document.resources,
    avatars: document.avatarResources,
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

export function createWechatConversationArchive(
  deps: WechatConversationArchiveDeps,
): WechatConversationArchive {
  const now = deps.now ?? Date.now;
  const maxTotalBytes = deps.maxTotalBytes ?? WECHAT_ARCHIVE_TOTAL_BYTES;
  return {
    async export(request) {
      // Admin first: a refused caller learns nothing about the conversation.
      const acting = await deps.requireAdmin();
      let envelope: unknown;
      try {
        envelope = await deps.readMessages({
          sessionId: request.sessionId,
          limit: WECHAT_EXPORT_MESSAGE_LIMIT,
        });
      } catch {
        throw archiveError(
          "WECHAT_EXPORT_UNAVAILABLE",
          "the conversation could not be read for the archive",
        );
      }
      const messages = readWechatExportMessages(envelope).slice(
        -WECHAT_EXPORT_MESSAGE_LIMIT,
      );
      if (messages.length === 0) {
        throw archiveError(
          "WECHAT_EXPORT_EMPTY",
          "the conversation has no messages to archive",
        );
      }
      const at = now();
      const suggestedName = exportZipFileName(
        `${request.sessionTitle}-archive`,
        at,
      );
      let choice;
      try {
        choice = await deps.showSaveDialog({
          title: "Export WeChat HTML archive",
          defaultPath: join(deps.defaultDirectory, suggestedName),
          filters: [{ name: "ZIP", extensions: ["zip"] }],
        });
      } catch {
        throw archiveError(
          "WECHAT_EXPORT_WRITE_FAILED",
          "the archive file could not be created",
        );
      }
      if (
        choice.canceled ||
        typeof choice.filePath !== "string" ||
        choice.filePath === ""
      ) {
        return { status: "canceled" };
      }

      const textOnly = request.textOnly === true;
      const files: WechatArchiveFile[] = [];
      const assets = new Map<string, { path: string; mime: string }>();
      const resources: WechatArchiveResource[] = [];
      let totalBytes = 0;
      let assetCount = 0;
      let skippedCount = 0;
      let excludedCount = 0;
      for (const [index, message] of messages.entries()) {
        if (
          !message.mediaId ||
          (message.kind !== "image" &&
            message.kind !== "voice" &&
            message.kind !== "video")
        ) {
          continue;
        }
        const kind = message.kind;
        if (textOnly) {
          // The quick preset keeps message metadata and records the deliberate
          // exclusion without touching the media service at all.
          resources.push({
            messageId: message.id,
            kind,
            status: "skipped",
            reason: "WECHAT_ARCHIVE_EXCLUDED",
          });
          excludedCount += 1;
          continue;
        }
        try {
          const media = await deps.readMedia({
            mediaId: message.mediaId,
            kind,
            maxBytes: Math.max(0, maxTotalBytes - totalBytes),
          });
          if (!media) {
            resources.push({ messageId: message.id, kind, status: "missing" });
            skippedCount += 1;
            continue;
          }
          if (totalBytes + media.bytes.byteLength > maxTotalBytes) {
            resources.push({
              messageId: message.id,
              kind,
              status: "skipped",
              reason: "WECHAT_ARCHIVE_SIZE_LIMIT",
            });
            skippedCount += 1;
            continue;
          }
          const path = `media/m${index}${extensionForMime(media.mime)}`;
          files.push({ path, data: media.bytes });
          assets.set(message.id, { path, mime: media.mime });
          totalBytes += media.bytes.byteLength;
          assetCount += 1;
          resources.push({
            messageId: message.id,
            kind,
            status: "saved",
            path,
            mime: media.mime,
            bytes: media.bytes.byteLength,
          });
        } catch (error) {
          resources.push({
            messageId: message.id,
            kind,
            status: "missing",
            reason: errorCode(error, "WECHAT_MEDIA_UNAVAILABLE"),
          });
          skippedCount += 1;
        }
      }

      const avatars = new Map<string, { path: string }>();
      const avatarResources: WechatArchiveAvatar[] = [];
      const senders = textOnly
        ? []
        : [
            ...new Set(
              messages
                .map((message) => message.senderUsername)
                .filter(
                  (value): value is string =>
                    typeof value === "string" && value !== "",
                ),
            ),
          ].slice(0, WECHAT_ARCHIVE_AVATAR_LIMIT);
      for (const [index, username] of senders.entries()) {
        try {
          const media = await deps.readAvatar(username);
          if (!media) {
            avatarResources.push({ username, status: "missing" });
            continue;
          }
          if (totalBytes + media.bytes.byteLength > maxTotalBytes) {
            avatarResources.push({ username, status: "missing" });
            continue;
          }
          const path = `avatars/a${index}${extensionForMime(media.mime)}`;
          files.push({ path, data: media.bytes });
          avatars.set(username, { path });
          totalBytes += media.bytes.byteLength;
          assetCount += 1;
          avatarResources.push({
            username,
            status: "saved",
            path,
            mime: media.mime,
          });
        } catch {
          avatarResources.push({ username, status: "missing" });
        }
      }

      const document: WechatArchiveDocument = {
        session: {
          id: request.sessionId,
          title: request.sessionTitle,
          ...(request.sessionKind ? { kind: request.sessionKind } : {}),
        },
        messages,
        exportedAt: at,
        appVersion: deps.appVersion,
        assets,
        avatars,
        resources,
        avatarResources,
      };
      let archive: Uint8Array;
      try {
        archive = await deps.zip([
          { path: "index.html", data: formatWechatArchiveHtml(document) },
          { path: "manifest.json", data: formatWechatArchiveManifest(document) },
          ...files,
        ]);
      } catch {
        throw archiveError(
          "WECHAT_EXPORT_WRITE_FAILED",
          "the archive could not be created",
        );
      }
      try {
        await deps.writeFile(choice.filePath, archive);
      } catch {
        throw archiveError(
          "WECHAT_EXPORT_WRITE_FAILED",
          "the archive file could not be written",
        );
      }
      let auditFailed = false;
      try {
        await deps.appendAudit({
          kind: "export",
          operatorId: acting.operatorId,
          conversationId: request.sessionId,
          status: "ok",
          reasonCode: "archive",
          payload: JSON.stringify({
            format: "html",
            messageCount: messages.length,
            assetCount,
            skippedCount,
            excludedCount,
          }),
          at,
        });
      } catch {
        auditFailed = true;
      }
      const fileName = basename(choice.filePath) || suggestedName;
      const result = {
        status: "saved" as const,
        format: "html" as const,
        messageCount: messages.length,
        assetCount,
        skippedCount,
        excludedCount,
        fileName,
      };
      return auditFailed ? { ...result, auditFailed: true } : result;
    },
  };
}
