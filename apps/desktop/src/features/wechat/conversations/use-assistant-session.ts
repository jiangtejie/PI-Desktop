/*
 * The assistant panel's session lifecycle.
 *
 * Opening the panel on a WeChat conversation ensures that conversation's PI
 * session and activates it in place, so the workbench stays mounted and the
 * panel's SessionPane is just the existing transcript. The manager is built
 * once per panel mount and receives every effect as a dependency, so this hook
 * only wires it to the session store and the renderer-local map.
 *
 * The language belongs in the effect dependencies: the session title is a
 * catalog string, so a language change re-runs ensure to rebuild the title.
 * ensure selects the already-mapped session in that case — no duplicate
 * create.
 *
 * The returned phase/id are derived, not passed through: the hook compares the
 * WeChat session id the settled state was computed for against the current
 * input, so the first frame after a conversation switch reports preparing
 * (idle when closed/none) instead of the previous conversation's assistant.
 * A settled ensure is ready only when its session is the active one; anything
 * else is a failure the panel may retry, never a transcript it does not own.
 */
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../../lib/api";
import { sessionIsArchived } from "../../../lib/sidebar-preferences";
import {
  loadAssistantSessionMap,
  saveAssistantSessionMap,
} from "../../../lib/wechat-assistant-sessions";
import { useAppStore } from "../../../stores/app-store";
import { createAssistantSessionManager } from "./assistant-session-manager";
import type { ConversationsSessionRef } from "./conversations-controller";

export type AssistantSessionPhase = "idle" | "preparing" | "ready" | "error";

/**
 * A settled ensure may only report ready when its session actually became the
 * active one. A select that lost its navigation intent (or was superseded by
 * a newer selection) leaves another session active, and rendering the panel
 * body then would show a transcript the panel does not own.
 */
export function assistantActivationPhase(
  assistantId: string | null,
  activeSessionId: string | null,
): "ready" | "error" {
  return assistantId !== null && assistantId === activeSessionId ? "ready" : "error";
}

/**
 * Settled hook state, labeled with the WeChat conversation it was computed for.
 * Effects run after paint, so the frame that follows a conversation switch
 * still holds the previous conversation's state; the label lets the returned
 * phase/id reject that frame instead of rendering the previous transcript.
 */
type AssistantSessionState = {
  phase: AssistantSessionPhase;
  assistantSessionId: string | null;
  wechatSessionId: string | null;
};

export function useAssistantSession(input: {
  open: boolean;
  accountKey: string;
  wechatSession: ConversationsSessionRef | null;
}): {
  phase: AssistantSessionPhase;
  assistantSessionId: string | null;
  retry: () => void;
} {
  const { t } = useTranslation();
  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState<AssistantSessionState>({
    phase: "idle",
    assistantSessionId: null,
    wechatSessionId: null,
  });
  const manager = useRef(
    createAssistantSessionManager({
      loadMap: loadAssistantSessionMap,
      saveMap: saveAssistantSessionMap,
      listSessions: () => {
        const state = useAppStore.getState();
        // An archived session is not a valid assistant target: leaving it out
        // makes ensure fall through to a fresh create and overwrite the map.
        return state.sessions.filter(
          (session) => !sessionIsArchived(session.id, state.sessionMeta),
        );
      },
      createSession: async (title) =>
        (await api.createSession({ title, mode: "agent" })).session,
      refreshSessions: () => useAppStore.getState().refreshSessions(),
      selectInPlace: (id) =>
        useAppStore.getState().selectSession(id, { inPlace: true }),
    }),
  );

  useEffect(() => {
    if (!input.open || !input.wechatSession) {
      setState({ phase: "idle", assistantSessionId: null, wechatSessionId: null });
      return;
    }
    const wechatSessionId = input.wechatSession.id;
    let active = true;
    setState({ phase: "preparing", assistantSessionId: null, wechatSessionId });
    void manager.current
      .ensure({
        accountKey: input.accountKey,
        wechatSessionId,
        title: t("privateDomain.assistant.sessionTitle", {
          title: input.wechatSession.title,
        }),
      })
      .then((id) => {
        if (!active) return;
        if (id === null) {
          setState({ phase: "idle", assistantSessionId: null, wechatSessionId });
          return;
        }
        const phase = assistantActivationPhase(
          id,
          useAppStore.getState().activeSessionId ?? null,
        );
        setState(
          phase === "ready"
            ? { phase, assistantSessionId: id, wechatSessionId }
            : { phase, assistantSessionId: null, wechatSessionId },
        );
      })
      .catch(() => {
        if (active) {
          setState({ phase: "error", assistantSessionId: null, wechatSessionId });
        }
      });
    return () => {
      active = false;
      manager.current.invalidate();
    };
  }, [input.open, input.accountKey, input.wechatSession?.id, nonce, t]);

  const targetWechatSessionId =
    input.open && input.wechatSession ? input.wechatSession.id : null;
  let phase = state.phase;
  let assistantSessionId = state.assistantSessionId;
  if (state.wechatSessionId !== targetWechatSessionId) {
    // The labeled state belongs to another conversation (or to closed/none):
    // report the wait instead of leaking the previous assistant into this frame.
    phase = targetWechatSessionId === null ? "idle" : "preparing";
    assistantSessionId = null;
  }
  return { phase, assistantSessionId, retry: () => setNonce((value) => value + 1) };
}
