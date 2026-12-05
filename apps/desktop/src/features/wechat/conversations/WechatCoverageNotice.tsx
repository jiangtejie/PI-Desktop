import { useTranslation } from "react-i18next";
import type { WechatKeyCoverage } from "@pi-desktop/shared";
import { IconTriangleAlert } from "../../../components/icons";

/**
 * The one partial-key-coverage banner shared by the list and the thread.
 *
 * A partial key ring is a warning about what can be read, not a failure of
 * the page, so it borrows the app's alert frame in its warning ink and stays
 * silent unless coverage is actually partial: complete coverage has nothing
 * to explain, and a missing snapshot is still loading.
 */
export function WechatCoverageNotice({
  coverage,
}: {
  coverage?: WechatKeyCoverage | null;
}) {
  const { t } = useTranslation();
  if (!coverage?.partial) return null;
  return (
    <div className="settings-config-sync-alert wechat-coverage-notice" role="status">
      <IconTriangleAlert
        aria-hidden
        className="settings-config-sync-alert-icon"
        size={16}
      />
      <div className="settings-config-sync-alert-copy">
        <p className="settings-config-sync-alert-text">
          {t("privateDomain.conversations.partialCoverage", {
            matched: coverage.matched,
            total: coverage.total,
          })}
        </p>
      </div>
    </div>
  );
}
