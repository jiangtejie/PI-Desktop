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
  const [state, setState] = useState<{
    phase: AssistantSessionPhase;
    assistantSessionId: string | null;
  }>({ phase: "idle", assistantSessionId: null });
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
      setState({ phase: "idle", assistantSessionId: null });
      return;
    }
    let active = true;
    setState({ phase: "preparing", assistantSessionId: null });
    void manager.current
      .ensure({
        accountKey: input.accountKey,
        wechatSessionId: input.wechatSession.id,
        title: t("privateDomain.assistant.sessionTitle", {
          title: input.wechatSession.title,
        }),
      })
      .then((id) => {
        if (!active) return;
        setState(
          id
            ? { phase: "ready", assistantSessionId: id }
            : { phase: "idle", assistantSessionId: null },
        );
      })
      .catch(() => {
        if (active) setState({ phase: "error", assistantSessionId: null });
      });
    return () => {
      active = false;
      manager.current.invalidate();
    };
  }, [input.open, input.accountKey, input.wechatSession?.id, nonce, t]);

  return { ...state, retry: () => setNonce((value) => value + 1) };
}
