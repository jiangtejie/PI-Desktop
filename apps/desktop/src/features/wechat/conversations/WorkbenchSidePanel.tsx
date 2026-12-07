/*
 * The Conversations workbench's right side panel.
 *
 * Closed it renders nothing: the destinations live in the reading pane's head
 * (one side-panel toggle with the open conversation's issue count) and, while
 * no conversation is open, in the session column's head (the all-scope issues
 * entry). Open it is a bounded column whose tab strip is the single switch
 * between its issues and assistant destinations. At narrow widths the panel
 * overlays the reading pane instead of sitting beside it, which covers the
 * head's toggle, so the tab strip also carries its own close control — the
 * panel is always dismissible from inside itself.
 *
 * The view owns no state: `open` and `mode` arrive as props (the workbench
 * holds them, because its ReactNode children cannot react to a mode held
 * inside a nested container), so the assistant child is built with
 * `open={mode === "assistant"}` and its session hook never ensures while the
 * panel is collapsed or showing the issues tab. The assistant body keeps its
 * own contract in `AssistantPanel.tsx`; the issues body arrives from the
 * workbench.
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { IconX } from "../../../components/icons";
import { TooltipButton } from "../../../components/ui";

export type SidePanelMode = "issues" | "assistant";

/*
 * The open panel's tab strip and body share stable ids, so each tab points at
 * the body it controls and the body names its active tab.
 */
const ISSUES_TAB_ID = "workbench-side-issues-tab";
const ASSISTANT_TAB_ID = "workbench-side-assistant-tab";
const BODY_ID = "workbench-side-panel-body";

export function WorkbenchSidePanelView({
  open,
  mode,
  issueCount,
  assistant,
  issues,
  onModeChange,
  onClose,
}: {
  open: boolean;
  mode: SidePanelMode;
  issueCount: number;
  assistant: ReactNode;
  issues: ReactNode;
  onModeChange: (mode: SidePanelMode) => void;
  /** Dismiss the panel from its own header; the head toggle is covered when
   * the panel overlays the reading pane at narrow widths. */
  onClose?: () => void;
}) {
  const { t } = useTranslation();
  if (!open) return null;
  return (
    <aside
      className="assistant-panel workbench-side-panel"
      aria-label={t("privateDomain.issues.rightPanelLabel")}
    >
      <header className="workbench-side-tabs">
        <div role="tablist">
          <button
            type="button"
            role="tab"
            id={ISSUES_TAB_ID}
            aria-controls={BODY_ID}
            aria-selected={mode === "issues"}
            onClick={() => onModeChange("issues")}
          >
            {t("privateDomain.issues.tabIssues")}
            {issueCount > 0 ? (
              <span className="workbench-side-tab-count">{issueCount}</span>
            ) : null}
          </button>
          <button
            type="button"
            role="tab"
            id={ASSISTANT_TAB_ID}
            aria-controls={BODY_ID}
            aria-selected={mode === "assistant"}
            onClick={() => onModeChange("assistant")}
          >
            {t("privateDomain.issues.tabAssistant")}
          </button>
        </div>
        {onClose ? (
          <TooltipButton
            type="button"
            className="workbench-side-close"
            tooltip={t("privateDomain.issues.closePanel")}
            ariaLabel={t("privateDomain.issues.closePanel")}
            onClick={onClose}
          >
            <IconX size={16} aria-hidden />
          </TooltipButton>
        ) : null}
      </header>
      <div
        className="workbench-side-body"
        role="tabpanel"
        id={BODY_ID}
        aria-labelledby={mode === "issues" ? ISSUES_TAB_ID : ASSISTANT_TAB_ID}
      >
        {mode === "issues" ? issues : assistant}
      </div>
    </aside>
  );
}
