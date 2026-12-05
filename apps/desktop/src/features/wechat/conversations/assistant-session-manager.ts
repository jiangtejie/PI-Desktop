/*
 * The workflow that opens a WeChat conversation into its own PI session.
 *
 * The manager is framework-free and takes every effect as a dependency, so
 * the assistant panel only wires it to the session store and the map above.
 *
 * Concurrent ensures for the same conversation share one in-flight create:
 * React StrictMode replays mount effects, and a replay must join the first
 * run instead of creating a second session. A generation counter makes only
 * the latest ensure select: an earlier ensure that resolves after a newer
 * one started still saves its mapping (the session exists and stays mapped)
 * but never moves the selection back to a conversation the user left.
 */
import { assistantSessionMapKey } from "./assistant-session-map";
import type { AssistantSessionMap } from "./assistant-session-map";

export type AssistantSessionManagerDeps = {
  loadMap(): AssistantSessionMap;
  saveMap(map: AssistantSessionMap): void;
  listSessions(): Array<{ id: string }>;
  createSession(title: string): Promise<{ id: string }>;
  refreshSessions(): Promise<void>;
  selectInPlace(id: string): Promise<void>;
};

export type AssistantSessionManager = {
  ensure(input: {
    accountKey: string;
    wechatSessionId: string;
    title: string;
  }): Promise<string | null>;
  invalidate(): void;
};

export function createAssistantSessionManager(
  deps: AssistantSessionManagerDeps,
): AssistantSessionManager {
  let generation = 0;
  const inflight = new Map<string, Promise<string>>();

  const createAndRemember = (key: string, title: string): Promise<string> => {
    let pending = inflight.get(key);
    if (!pending) {
      pending = (async () => {
        const created = await deps.createSession(title);
        const map = deps.loadMap();
        map[key] = created.id;
        deps.saveMap(map);
        await deps.refreshSessions();
        return created.id;
      })().finally(() => {
        inflight.delete(key);
      });
      inflight.set(key, pending);
    }
    return pending;
  };

  return {
    async ensure({ accountKey, wechatSessionId, title }) {
      const run = ++generation;
      const key = assistantSessionMapKey(accountKey, wechatSessionId);
      const mapped = deps.loadMap()[key];
      if (mapped && deps.listSessions().some((session) => session.id === mapped)) {
        await deps.selectInPlace(mapped);
        return run === generation ? mapped : null;
      }
      const id = await createAndRemember(key, title);
      if (run !== generation) return null;
      await deps.selectInPlace(id);
      return run === generation ? id : null;
    },
    invalidate() {
      generation += 1;
    },
  };
}
