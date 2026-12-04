/** P0 S6 spike: a read-only fixture agent tool. Not production code. */

const sessions = [
  {
    id: "group-product",
    title: "产品交流群",
    kind: "group",
    unread: 3,
    lastMessageAt: 1_796_000_300_000,
  },
  {
    id: "direct-customer-a",
    title: "客户 A",
    kind: "direct",
    unread: 1,
    lastMessageAt: 1_796_000_200_000,
  },
  {
    id: "official-notice",
    title: "公众号通知",
    kind: "official",
    unread: 0,
    lastMessageAt: 1_796_000_100_000,
  },
];

async function onLoad() {
  await pi.agent.registerTool({
    name: "list_sessions",
    description: "List fixture WeChat sessions for the P0 spike.",
    risk: "low",
    schema: {
      type: "object",
      properties: {
        limit: { type: "number" },
      },
    },
    execute: async (args) => {
      const limit = Math.max(1, Math.min(20, Number(args?.limit ?? 10) || 10));
      return {
        ok: true,
        source: "fixture",
        pluginId: pi.plugin.getId(),
        sessions: sessions.slice(0, limit),
      };
    },
  });
}

async function onUnload() {
  await pi.agent.unregisterTool("list_sessions");
}

module.exports = { onLoad, onUnload };
