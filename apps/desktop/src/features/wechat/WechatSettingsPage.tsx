import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { WechatConnectionStatus } from "@pi-desktop/shared";
import { Button } from "../../components/ui";
import { IconRefresh, IconTriangleAlert } from "../../components/icons";
import { SettingsCard } from "../settings/primitives";
import { WechatConnectionCard } from "./WechatConnectionCard";
import {
  EMPTY_WECHAT_STAGED,
  readWechatErrorCode,
  wechatApi,
  wechatErrorCopyKey,
  type WechatStagedSelection,
} from "./wechat-api";

/**
 * Settings -> WeChat.
 *
 * The page owns the connection workflow: it reads `connection.status` on
 * mount, runs the pickers/imports/connect/disconnect through the typed API, and
 * re-reads the status after every action so what it shows is what Main did.
 * The card below is presentational and the native consent dialog in Main stays
 * authoritative; the page checkbox is only a review affordance. No key value,
 * key-ring content, image-key content, or renderer-supplied path crosses this
 * boundary.
 */
type BusyAction =
  | "load"
  | "refresh"
  | "chooseRoot"
  | "importKeyRing"
  | "importImageKeys"
  | "connect"
  | "cancel"
  | "disconnect";

export function WechatSettingsPage() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<WechatConnectionStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<BusyAction | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [staged, setStaged] = useState<WechatStagedSelection>(EMPTY_WECHAT_STAGED);
  const [consentChecked, setConsentChecked] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const mountedRef = useRef(true);
  const requestRef = useRef(0);

  const refresh = useCallback(async (initial = false) => {
    const requestId = ++requestRef.current;
    setBusy(initial ? "load" : "refresh");
    setActionError(null);
    if (initial) setLoading(true);
    try {
      const next = await wechatApi.status();
      if (!mountedRef.current || requestId !== requestRef.current) return;
      setStatus(next);
      if (next.state === "connected") {
        setStaged(EMPTY_WECHAT_STAGED);
        setReplacing(false);
      }
    } catch (error) {
      if (!mountedRef.current || requestId !== requestRef.current) return;
      setActionError(readWechatErrorCode(error) ?? "WECHAT_CONNECTION_INVALID");
    } finally {
      if (mountedRef.current && requestId === requestRef.current) {
        setLoading(false);
        setBusy(null);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void refresh(true);
    return () => {
      mountedRef.current = false;
      requestRef.current += 1;
    };
  }, [refresh]);

  /** A status-returning action; failures stay visible and re-read the truth. */
  const run = useCallback(
    async (operation: BusyAction, action: () => Promise<WechatConnectionStatus>) => {
      setBusy(operation);
      setActionError(null);
      try {
        const next = await action();
        if (!mountedRef.current) return;
        setStatus(next);
        if (next.state === "connected") {
          setStaged(EMPTY_WECHAT_STAGED);
          setReplacing(false);
        }
      } catch (error) {
        if (!mountedRef.current) return;
        setActionError(readWechatErrorCode(error) ?? "WECHAT_CONNECTION_INVALID");
        void refresh();
      } finally {
        if (mountedRef.current) setBusy(null);
      }
    },
    [refresh],
  );

  const chooseRoot = useCallback(async () => {
    setBusy("chooseRoot");
    setActionError(null);
    try {
      const selection = await wechatApi.chooseRoot();
      if (!mountedRef.current || "canceled" in selection) return;
      setStaged((current) => ({ ...current, root: selection.path }));
    } catch (error) {
      if (!mountedRef.current) return;
      setActionError(readWechatErrorCode(error) ?? "WECHAT_CONNECTION_INVALID");
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  }, []);

  const importKeyRing = useCallback(async () => {
    setBusy("importKeyRing");
    setActionError(null);
    try {
      const selection = await wechatApi.importKeyRing();
      if (!mountedRef.current || "canceled" in selection) return;
      setStaged((current) => ({ ...current, keyRing: selection }));
    } catch (error) {
      if (!mountedRef.current) return;
      setActionError(readWechatErrorCode(error) ?? "WECHAT_CONNECTION_INVALID");
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  }, []);

  const importImageKeys = useCallback(async () => {
    setBusy("importImageKeys");
    setActionError(null);
    try {
      const selection = await wechatApi.importImageKeys();
      if (!mountedRef.current || "canceled" in selection) return;
      setStaged((current) => ({ ...current, imageKeys: true }));
    } catch (error) {
      if (!mountedRef.current) return;
      setActionError(readWechatErrorCode(error) ?? "WECHAT_CONNECTION_INVALID");
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  }, []);

  const connect = useCallback(() => void run("connect", wechatApi.connect), [run]);

  const cancel = useCallback(async () => {
    setBusy("cancel");
    setActionError(null);
    try {
      // Main clears its staged selection here too; a cancel with no candidate
      // only returns the current snapshot.
      const next = await wechatApi.cancel();
      if (!mountedRef.current) return;
      setStatus(next);
      setStaged(EMPTY_WECHAT_STAGED);
      setReplacing(false);
    } catch (error) {
      if (!mountedRef.current) return;
      setActionError(readWechatErrorCode(error) ?? "WECHAT_CONNECTION_INVALID");
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  }, []);

  const disconnect = useCallback(async () => {
    if (!window.confirm(t("wechat.connection.disconnectConfirm"))) return;
    await run("disconnect", wechatApi.disconnect);
    if (!mountedRef.current) return;
    setStaged(EMPTY_WECHAT_STAGED);
    setReplacing(false);
    setConsentChecked(false);
  }, [run, t]);

  const replaceKeys = useCallback(async () => {
    // Clear Main's staged memory before a new import, so a later connect can
    // never reuse a folder or keys left over from an abandoned attempt.
    setBusy("cancel");
    setActionError(null);
    try {
      const next = await wechatApi.cancel();
      if (!mountedRef.current) return;
      setStatus(next);
      setStaged(EMPTY_WECHAT_STAGED);
      setConsentChecked(false);
      setReplacing(true);
    } catch (error) {
      if (!mountedRef.current) return;
      setActionError(readWechatErrorCode(error) ?? "WECHAT_CONNECTION_INVALID");
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  }, []);

  const retry = useCallback(() => void refresh(), [refresh]);

  const actionErrorNotice =
    actionError === null ? null : (
      <div className="settings-config-sync-alert" role="alert">
        <IconTriangleAlert aria-hidden className="settings-config-sync-alert-icon" size={16} />
        <div className="settings-config-sync-alert-copy">
          <p className="settings-config-sync-alert-title">{t("wechat.error.title")}</p>
          <p className="settings-config-sync-alert-text">
            {t(wechatErrorCopyKey(actionError))} <code>{actionError}</code>
          </p>
          <div className="settings-config-sync-actions">
            <Button size="sm" variant="secondary" disabled={busy !== null} onClick={retry}>
              <IconRefresh size={14} />
              {t("wechat.error.retry")}
            </Button>
          </div>
        </div>
      </div>
    );

  if (status === null) {
    return (
      <div className="settings-stack" aria-busy={loading || undefined}>
        {actionError === null ? (
          <SettingsCard title={t("wechat.connection.title")}>
            <div className="settings-config-sync-refresh" role="status">
              <IconRefresh size={14} />
              {t("common.loading")}
            </div>
          </SettingsCard>
        ) : (
          actionErrorNotice
        )}
      </div>
    );
  }

  return (
    <div className="settings-stack">
      {actionErrorNotice}
      <WechatConnectionCard
        status={status}
        staged={staged}
        consentChecked={consentChecked}
        onConsentChange={setConsentChecked}
        busy={busy !== null}
        replacing={replacing}
        onChooseRoot={() => void chooseRoot()}
        onImportKeyRing={() => void importKeyRing()}
        onImportImageKeys={() => void importImageKeys()}
        onConnect={connect}
        onCancel={() => void cancel()}
        onDisconnect={() => void disconnect()}
        onReplaceKeys={() => void replaceKeys()}
        onRefresh={() => void refresh()}
        onRetry={retry}
      />
    </div>
  );
}
