/*
 * Renderer-local memory for the PI session behind each WeChat conversation.
 *
 * The mapping is presentation state of this window — which assistant session
 * a conversation was opened into — so it lives in localStorage, like the
 * startup hints, and never in host-owned settings. A blocked or corrupt
 * store degrades to an empty map: the next ensure rebuilds the mapping by
 * creating a fresh session.
 *
 * The module is pure renderer-local state: it has no imports, so both the
 * WeChat feature and the shared session-create rule can read it without a
 * dependency cycle.
 */

export const WECHAT_ASSISTANT_MAP_STORAGE_KEY = "pi.desktop.wechatAssistantSessions.v1";
export type AssistantSessionMap = Record<string, string>;

export function assistantSessionMapKey(accountKey: string, wechatSessionId: string): string {
  return `${accountKey}|${wechatSessionId}`;
}

function defaultStorage(): Pick<Storage, "getItem" | "setItem"> | null {
  try {
    return typeof globalThis !== "undefined" && "localStorage" in globalThis
      ? globalThis.localStorage
      : null;
  } catch {
    return null;
  }
}

export function loadAssistantSessionMap(
  storage: Pick<Storage, "getItem"> | null = defaultStorage(),
): AssistantSessionMap {
  try {
    const raw = storage?.getItem(WECHAT_ASSISTANT_MAP_STORAGE_KEY);
    const value = raw ? JSON.parse(raw) : null;
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value).filter(
        (entry): entry is [string, string] =>
          typeof entry[0] === "string" && typeof entry[1] === "string",
      ),
    );
  } catch {
    return {};
  }
}

export function saveAssistantSessionMap(
  map: AssistantSessionMap,
  storage: Pick<Storage, "setItem"> | null = defaultStorage(),
): void {
  try {
    storage?.setItem(WECHAT_ASSISTANT_MAP_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // A blocked store only means the mapping is rebuilt next time.
  }
}

/**
 * The PI sessions a WeChat conversation already owns.
 *
 * These are not empty New Task slots even before their first prompt: handing
 * one out would silently move a conversation's assistant into a fresh chat.
 * Reading the live store keeps the guard correct when the panel maps and the
 * user opens New Task in the same window.
 */
export function reservedAssistantSessionIds(): Set<string> {
  return new Set(Object.values(loadAssistantSessionMap()));
}
