/*
 * The Conversations workbench's right rail: a two-destination side panel.
 *
 * Collapsed it is a slim rail with one button per destination — Issues, with
 * the open-issue count as a badge, and Assistant. Open it is a bounded column
 * whose tab strip names both destinations, shows the open-issue count beside
 * the Issues tab, and carries the single collapse control; the body renders
 * only the active destination's subtree.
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
import { IconListChecks, IconPanel, IconSparkles } from "../../../components/icons";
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
  onToggle,
  onModeChange,
}: {
  open: boolean;
  mode: SidePanelMode;
  issueCount: number;
  assistant: ReactNode;
  issues: ReactNode;
  onToggle: () => void;
  onModeChange: (mode: SidePanelMode) => void;
}) {
  const { t } = useTranslation();
  if (!open) {
    return (
      <aside
        className="assistant-panel-rail"
        aria-label={t("privateDomain.issues.panelLabel")}
      >
        <TooltipButton
          type="button"
          className="assistant-panel-toggle"
          tooltip={t("privateDomain.issues.tabIssues")}
          ariaLabel={t("privateDomain.issues.tabIssues")}
          aria-expanded={false}
          onClick={() => {
            onModeChange("issues");
            onToggle();
          }}
        >
          <IconListChecks size={18} />
          {issueCount > 0 ? (
            <span className="workbench-side-rail-badge">{issueCount}</span>
          ) : null}
        </TooltipButton>
        <TooltipButton
          type="button"
          className="assistant-panel-toggle"
          tooltip={t("privateDomain.issues.tabAssistant")}
          ariaLabel={t("privateDomain.issues.tabAssistant")}
          aria-expanded={false}
          onClick={() => {
            onModeChange("assistant");
            onToggle();
          }}
        >
          <IconSparkles size={18} />
        </TooltipButton>
      </aside>
    );
  }
  return (
    <aside
      className="assistant-panel workbench-side-panel"
      aria-label={t("privateDomain.issues.panelLabel")}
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
        <TooltipButton
          type="button"
          className="assistant-panel-collapse"
          tooltip={t("privateDomain.assistant.collapse")}
          ariaLabel={t("privateDomain.assistant.collapse")}
          onClick={onToggle}
        >
          <IconPanel size={16} />
        </TooltipButton>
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
