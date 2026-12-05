import { describe, expect, it } from "vitest";
import {
  WECHAT_PLAN_SAFE_TOOL_NAMES,
  WECHAT_TOOL_NAMES,
  wechatToolDescriptions,
  wechatToolParameters,
} from "./wechat-tools.js";

describe("WeChat tool declarations", () => {
  it("names exactly three tools", () => {
    expect(WECHAT_TOOL_NAMES).toEqual([
      "wechat_list_sessions",
      "wechat_get_messages",
      "wechat_get_media",
    ]);
  });

  it("keeps media out of contract modes", () => {
    expect(WECHAT_PLAN_SAFE_TOOL_NAMES).toEqual([
      "wechat_list_sessions",
      "wechat_get_messages",
    ]);
  });

  it("declares limits and required mediaId", () => {
    expect(wechatToolParameters.wechat_list_sessions.limit).toBeDefined();
    expect(wechatToolParameters.wechat_get_messages.sessionId).toBeDefined();
    expect(wechatToolParameters.wechat_get_media.mediaId).toBeDefined();
    expect(wechatToolDescriptions.wechat_get_media).toContain("metadata");
  });
});
