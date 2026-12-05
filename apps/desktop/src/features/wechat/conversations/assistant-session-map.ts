/*
 * Renderer-local memory for the PI session behind each WeChat conversation.
 *
 * The mapping is presentation state of this window — which assistant session
 * a conversation was opened into — so it lives in localStorage, like the
 * startup hints, and never in host-owned settings. A blocked or corrupt
 * store degrades to an empty map: the next ensure rebuilds the mapping by
 * creating a fresh session.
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
