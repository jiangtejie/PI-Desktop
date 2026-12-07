import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  AppSettings,
  WechatIssueSettings as WechatIssueSettingsValue,
} from "@pi-desktop/shared";
import { normalizeWechatIssueSettings } from "@pi-desktop/shared";
import { Button, Input, SettingsToggle } from "../../../components/ui";
import { SettingsMenuSelect } from "../../../components/settings/SettingsMenuSelect";
import { SettingsCard, SettingsRow } from "../primitives";

/** Bounds shared by the number rows and the write path. The host normalizer
 * caps the same upper ends; the lower end lives here so 0 never persists. */
const AUTO_CLOSE_HOURS_MIN = 1;
const AUTO_CLOSE_HOURS_MAX = 720;
const STALLED_DAYS_MIN = 1;
const STALLED_DAYS_MAX = 365;

/** Shown (and saved once edited) while the user has not chosen. */
const AUTO_CLOSE_HOURS_DEFAULT = 72;
const STALLED_DAYS_DEFAULT = 14;

/**
 * Parse one typed threshold, or null when it is not a usable number.
 *
 * Empty and non-numeric drafts are rejected rather than coerced, so a cleared
 * field never writes NaN; fractions floor and out-of-range values clamp to the
 * row's bounds the way the host normalizer would.
 */
export function clampWechatIssueThreshold(
  raw: string,
  min: number,
  max: number,
): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}

/**
 * Settings -> WeChat -> Smart issues.
 *
 * The three decisions only the user can make live here: whether the engine
 * exists at all, which model analyses watched conversations, and after how
 * long a customer's silence closes or stalls an issue. The panel's engine-off
 * copy points at this section by title, and every write merges the stored
 * value, applies one change, and passes through the shared normalizer before
 * it leaves the renderer. The number rows keep a draft and commit on blur, so
 * half-typed or cleared input never reaches the settings write.
 */
export function WechatIssueSettings({
  settings,
  modelOptions,
  saveSettings,
  catalogError = false,
  onRetryCatalog,
}: {
  settings: AppSettings;
  modelOptions: Array<{ id: string; label: string }>;
  saveSettings: (patch: Partial<AppSettings>) => Promise<void>;
  /** The provider catalog read failed, so the stored binding cannot be resolved. */
  catalogError?: boolean;
  onRetryCatalog?: () => void;
}) {
  const { t } = useTranslation();
  const value = normalizeWechatIssueSettings(settings.wechatIssues);
  const resolvedModelId = value.modelId ?? settings.defaultModelId;
  const resolvedProviderId = value.providerId ?? settings.defaultProviderId;
  const modelMissing =
    value.enabled === true &&
    (typeof resolvedProviderId !== "string" ||
      resolvedProviderId === "" ||
      typeof resolvedModelId !== "string" ||
      resolvedModelId === "");
  const selectedModelId =
    value.providerId && value.modelId ? `${value.providerId}:${value.modelId}` : "";
  // A stored binding the catalog no longer offers would otherwise render as a
  // bare providerId:modelId; give it its own readable option instead.
  const modelStale =
    selectedModelId !== "" &&
    !modelOptions.some((option) => option.id === selectedModelId);
  const selectOptions = modelStale
    ? [
        modelOptions[0] ?? { id: "", label: t("wechat.issuesSettings.chooseModel") },
        { id: selectedModelId, label: t("wechat.issuesSettings.modelUnavailable") },
        ...modelOptions.slice(1),
      ]
    : modelOptions;
  const autoCloseHours = value.autoCloseHours ?? AUTO_CLOSE_HOURS_DEFAULT;
  const stalledDays = value.stalledDays ?? STALLED_DAYS_DEFAULT;
  const [hoursDraft, setHoursDraft] = useState(String(autoCloseHours));
  const [daysDraft, setDaysDraft] = useState(String(stalledDays));

  useEffect(() => {
    setHoursDraft(String(value.autoCloseHours ?? AUTO_CLOSE_HOURS_DEFAULT));
  }, [value.autoCloseHours]);
  useEffect(() => {
    setDaysDraft(String(value.stalledDays ?? STALLED_DAYS_DEFAULT));
  }, [value.stalledDays]);

  const patch = (next: WechatIssueSettingsValue) =>
    saveSettings({
      wechatIssues: normalizeWechatIssueSettings({ ...value, ...next }),
    });

  const commitAutoCloseHours = () => {
    const next = clampWechatIssueThreshold(hoursDraft, AUTO_CLOSE_HOURS_MIN, AUTO_CLOSE_HOURS_MAX);
    // A cleared or unreadable draft falls back to the stored value without a write.
    if (next === null) {
      setHoursDraft(String(autoCloseHours));
      return;
    }
    setHoursDraft(String(next));
    if (next === autoCloseHours) return;
    void patch({ autoCloseHours: next }).catch(() => setHoursDraft(String(autoCloseHours)));
  };

  const commitStalledDays = () => {
    const next = clampWechatIssueThreshold(daysDraft, STALLED_DAYS_MIN, STALLED_DAYS_MAX);
    if (next === null) {
      setDaysDraft(String(stalledDays));
      return;
    }
    setDaysDraft(String(next));
    if (next === stalledDays) return;
    void patch({ stalledDays: next }).catch(() => setDaysDraft(String(stalledDays)));
  };

  return (
    <SettingsCard title={t("wechat.issuesSettings.title")}>
      <SettingsRow
        title={t("wechat.issuesSettings.enable")}
        description={t("wechat.issuesSettings.enableHint")}
      >
        <SettingsToggle
          checked={value.enabled === true}
          label={t("wechat.issuesSettings.enable")}
          onChange={() => void patch({ enabled: value.enabled !== true })}
        />
      </SettingsRow>
      <SettingsRow
        title={t("wechat.issuesSettings.model")}
        description={t(
          modelMissing
            ? "wechat.issuesSettings.modelMissing"
            : "wechat.issuesSettings.modelHint",
        )}
        detail={
          catalogError ? (
            <span className="wechat-issues-catalog-error">
              {t("wechat.issuesSettings.catalogError")}{" "}
              {onRetryCatalog ? (
                <Button size="sm" variant="ghost" onClick={onRetryCatalog}>
                  {t("wechat.issuesSettings.catalogRetry")}
                </Button>
              ) : null}
            </span>
          ) : modelStale ? (
            <span>{t("wechat.issuesSettings.modelUnavailable")}</span>
          ) : null
        }
      >
        <SettingsMenuSelect
          label={t("wechat.issuesSettings.model")}
          value={selectedModelId}
          options={selectOptions}
          onChange={(id) => {
            // The empty default option is the engine fallback: clearing the
            // binding lets the issue cycle use the chat model.
            if (!id) {
              void patch({ providerId: undefined, modelId: undefined });
              return;
            }
            const separator = id.indexOf(":");
            if (separator <= 0 || separator === id.length - 1) return;
            void patch({
              providerId: id.slice(0, separator),
              modelId: id.slice(separator + 1),
            });
          }}
        />
      </SettingsRow>
      <SettingsRow title={t("wechat.issuesSettings.autoCloseHours")}>
        <Input
          type="number"
          min={AUTO_CLOSE_HOURS_MIN}
          max={AUTO_CLOSE_HOURS_MAX}
          step={1}
          inputMode="numeric"
          aria-label={t("wechat.issuesSettings.autoCloseHours")}
          value={hoursDraft}
          onChange={(event) => setHoursDraft(event.target.value)}
          onBlur={commitAutoCloseHours}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
        />
      </SettingsRow>
      <SettingsRow title={t("wechat.issuesSettings.stalledDays")}>
        <Input
          type="number"
          min={STALLED_DAYS_MIN}
          max={STALLED_DAYS_MAX}
          step={1}
          inputMode="numeric"
          aria-label={t("wechat.issuesSettings.stalledDays")}
          value={daysDraft}
          onChange={(event) => setDaysDraft(event.target.value)}
          onBlur={commitStalledDays}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
        />
      </SettingsRow>
    </SettingsCard>
  );
}
