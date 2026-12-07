import { useEffect, useState } from "react";
import type { WechatRootList } from "@pi-desktop/shared";
import { wechatApi, type WechatConnectionApi } from "./wechat-api";

const EMPTY_ROOTS: WechatRootList = { baseRoot: null, roots: [] };

/**
 * Account-folder discovery for the connection card. This is a directory-name
 * read in Main; a failure or a missing Documents folder is an empty dropdown,
 * never a page error, and the manual folder picker stays available.
 */
export function useWechatRoots(
  api: WechatConnectionApi = wechatApi,
): WechatRootList & { loading: boolean } {
  const [state, setState] = useState<WechatRootList & { loading: boolean }>({
    ...EMPTY_ROOTS,
    loading: true,
  });
  useEffect(() => {
    let active = true;
    setState((current) => ({ ...current, loading: true }));
    void api
      .listRoots()
      .then((roots) => {
        if (active) setState({ ...roots, loading: false });
      })
      .catch(() => {
        if (active) setState({ ...EMPTY_ROOTS, loading: false });
      });
    return () => {
      active = false;
    };
  }, [api]);
  return state;
}
