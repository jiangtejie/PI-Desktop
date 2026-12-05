import { useEffect, useRef } from "react";

/**
 * Re-read the connection snapshot when the Settings overlay closes.
 *
 * Settings is a modal overlay, not a route: opening it keeps Conversations
 * mounted underneath, so a connect, disconnect, or replacement performed in
 * Settings -> WeChat would otherwise leave this surface showing the snapshot it
 * read at mount. The re-read starts only on a true -> false transition of
 * `settingsOpen`, uses the flow's passive `sync` (stored snapshot), and never
 * starts the data service.
 */
export function useSettingsCloseRefresh(
  flow: { sync(): Promise<void> },
  settingsOpen: boolean,
): void {
  const wasOpen = useRef(settingsOpen);
  useEffect(() => {
    const closed = wasOpen.current && !settingsOpen;
    wasOpen.current = settingsOpen;
    if (closed) void flow.sync();
  }, [flow, settingsOpen]);
}
