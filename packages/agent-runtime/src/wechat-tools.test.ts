import { describe, expect, it } from "vitest";
import {
  WECHAT_PLAN_SAFE_TOOL_NAMES,
  WECHAT_TOOL_NAMES,
  wechatToolDescriptions,
  wechatToolParameters,
} from "./wechat-tools.js";

describe("WeChat tool declarations", () => {
  it("names exactly five tools", () => {
    expect(WECHAT_TOOL_NAMES).toEqual([
      "wechat_list_sessions",
      "wechat_get_messages",
      "wechat_list_contacts",
      "wechat_search_messages",
      "wechat_get_media",
    ]);
  });

  it("keeps media out of contract modes", () => {
    expect(WECHAT_PLAN_SAFE_TOOL_NAMES).toEqual([
      "wechat_list_sessions",
      "wechat_get_messages",
      "wechat_list_contacts",
      "wechat_search_messages",
    ]);
  });

  it("declares limits and required mediaId", () => {
    expect(wechatToolParameters.wechat_list_sessions.limit).toBeDefined();
    expect(wechatToolParameters.wechat_get_messages.sessionId).toBeDefined();
    expect(wechatToolParameters.wechat_get_media.mediaId).toBeDefined();
    expect(wechatToolDescriptions.wechat_get_media).toContain("metadata");
  });

  it("declares the contact and message-search parameters", () => {
    expect(wechatToolParameters.wechat_list_contacts.query).toBeDefined();
    expect(wechatToolParameters.wechat_list_contacts.limit).toBeDefined();
    expect(wechatToolParameters.wechat_search_messages.query).toBeDefined();
    expect(wechatToolParameters.wechat_search_messages.limit).toBeDefined();
    expect(wechatToolDescriptions.wechat_list_contacts).toContain("max 50");
    expect(wechatToolDescriptions.wechat_search_messages).toContain("max 20");
  });
});
