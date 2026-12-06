import { describe, expect, it } from "vitest";
import {
  normalizeWechatIssueSettings,
  isWechatIssueStatus,
  WECHAT_ISSUE_TYPES,
} from "./wechat.js";

describe("wechat issue contract", () => {
  it("accepts only the four statuses", () => {
    for (const status of ["open", "done", "stalled", "archived"] as const) {
      expect(isWechatIssueStatus(status)).toBe(true);
    }
    expect(isWechatIssueStatus("pending")).toBe(false);
  });

  it("lists the seven issue types", () => {
    expect(WECHAT_ISSUE_TYPES).toEqual([
      "complaint", "aftersales", "logistics", "price", "inquiry", "suggestion", "other",
    ]);
  });

  it("normalizes settings and refuses non-positive thresholds", () => {
    expect(normalizeWechatIssueSettings(undefined)).toEqual({ enabled: false });
    expect(normalizeWechatIssueSettings({ enabled: true, autoCloseHours: -3 })).toEqual({
      enabled: true,
    });
    expect(
      normalizeWechatIssueSettings({ enabled: true, providerId: "p", modelId: "m", autoCloseHours: 48, stalledDays: 7 }),
    ).toEqual({ enabled: true, providerId: "p", modelId: "m", autoCloseHours: 48, stalledDays: 7 });
  });
});
