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
 */
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { WechatSessionSummary } from "@pi-desktop/shared";
import { api } from "../../../lib/api";
import { useAppStore } from "../../../stores/app-store";
import { createAssistantSessionManager } from "./assistant-session-manager";
import {
  loadAssistantSessionMap,
  saveAssistantSessionMap,
} from "./assistant-session-map";

export type AssistantSessionPhase = "idle" | "preparing" | "ready" | "error";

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
  wechatSession: WechatSessionSummary | null;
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
      listSessions: () => useAppStore.getState().sessions,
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
        setState(
          id
            ? { phase: "ready", assistantSessionId: id, wechatSessionId }
            : { phase: "idle", assistantSessionId: null, wechatSessionId },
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
