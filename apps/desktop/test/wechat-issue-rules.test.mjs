import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const T0 = Date.UTC(2026, 11, 6, 9, 0, 0);

async function withModules(run) {
  const server = await createServer({ root: ROOT, configFile: false, logLevel: "silent", server: { middlewareMode: true, hmr: false, ws: false }, esbuild: { jsx: "automatic" }, appType: "custom", optimizeDeps: { noDiscovery: true, include: [] } });
  try {
    const segments = await server.ssrLoadModule("/electron/main/runtime/wechat-issue-engine/segments.ts");
    const similarity = await server.ssrLoadModule("/electron/main/runtime/wechat-issue-engine/similarity.ts");
    const settle = await server.ssrLoadModule("/electron/main/runtime/wechat-issue-engine/settle.ts");
    const extract = await server.ssrLoadModule("/electron/main/runtime/wechat-issue-engine/extract.ts");
    const prompt = await server.ssrLoadModule("/electron/main/runtime/wechat-issue-engine/prompt.ts");
    const rules = await server.ssrLoadModule("/electron/main/runtime/wechat-issue-engine/rules.ts");
    return await run({ ...segments, ...similarity, ...settle, ...extract, ...prompt, ...rules });
  } finally {
    await server.close();
  }
}

const msg = (id, sender, isSend, at, text = "") => ({ id, sessionId: "s1", sender, kind: "text", text, createdAt: at, isSend });

test("segments split on a fifteen-minute gap and cap each batch", async () => {
  await withModules(({ segmentMessages }) => {
    const rows = [msg("a", "Li", false, T0), msg("b", "Li", false, T0 + 60_000), msg("c", "Li", false, T0 + 16 * 60_000)];
    assert.deepEqual(segmentMessages(rows).map((batch) => batch.map((m) => m.id)), [["a", "b"], ["c"]]);
    const many = Array.from({ length: 250 }, (_, i) => msg(`m${i}`, "Li", false, T0 + i * 1000));
    const batches = segmentMessages(many);
    assert.equal(batches.length, 2);
    assert.equal(batches[0].length, 200);
  });
});

test("the watermark keeps the max moment and its ids", async () => {
  await withModules(({ nextWatermark }) => {
    const rows = [msg("a", "Li", false, T0), msg("b", "Li", false, T0 + 1000), msg("c", "Li", false, T0 + 1000)];
    assert.deepEqual(nextWatermark(rows), { watermarkMs: T0 + 1000, ids: ["b", "c"] });
    assert.deepEqual(nextWatermark([]), { watermarkMs: 0, ids: [] });
  });
});

test("settlement follows attribution, silence, and stalling", async () => {
  await withModules(({ settleIssues }) => {
    const open = (id, anchorAt, followUp = false, followUpAt) => ({
      id, sessionId: "s1", sessionTitle: "S", type: "inquiry", title: "T", summary: "S",
      status: "open", doubt: false, customers: ["Li"], anchorMessageId: "a", anchorAt,
      followUp, followUpAt, autoDone: false, reopenCount: 0, createdAt: anchorAt, updatedAt: anchorAt,
      evidence: [{ messageId: "a", role: "anchor", sender: "Li", snippet: "", createdAt: anchorAt }],
    });
    const replies = new Map([["s1", [msg("r", "Me", true, T0 + 3600_000)]]]);
    const [replied] = settleIssues([open("i1", T0)], replies, T0 + 2 * 3600_000, { autoCloseHours: 72, stalledDays: 14 });
    assert.equal(replied.followUp, true);
    assert.equal(replied.followUpAt, T0 + 3600_000);

    const [closed] = settleIssues([open("i2", T0, true, T0 + 3600_000)], new Map(), T0 + 74 * 3600_000, { autoCloseHours: 72, stalledDays: 14 });
    assert.equal(closed.status, "done");
    assert.equal(closed.autoDone, true);

    const [stalled] = settleIssues([open("i3", T0)], new Map(), T0 + 15 * 24 * 3600_000, { autoCloseHours: 72, stalledDays: 14 });
    assert.equal(stalled.status, "stalled");
  });
});

test("title similarity merges near duplicates only", async () => {
  await withModules(({ titleSimilarity }) => {
    assert.ok(titleSimilarity("尺码表发我一下", "帮我发一下尺码表") >= 0.4);
    assert.ok(titleSimilarity("尺码表发我一下", "退款进度到哪了") < 0.2);
  });
});

test("malformed model output is discarded, never half-applied", async () => {
  await withModules(({ parseExtractionOutput }) => {
    assert.equal(parseExtractionOutput("not json"), null);
    assert.equal(parseExtractionOutput(JSON.stringify({ issues: [{ type: "unknown" }] })), null);
    const batch = [msg("a", "Li", false, T0, "有尺码表吗")];
    const ok = parseExtractionOutput(JSON.stringify({
      issues: [{ type: "inquiry", title: "要尺码表", summary: "客户询问尺码表", customers: ["Li"], anchorMessageId: "a", evidenceMessageIds: ["a"] }],
      sameAs: [],
    }), batch);
    assert.equal(ok.issues.length, 1);
  });
});

test("the parser validates every issue, normalizes it, and keeps only in-batch evidence", async () => {
  await withModules(({ parseExtractionOutput }) => {
    const batch = [msg("a", "Li", false, T0, "有尺码表吗"), msg("b", "Li", false, T0 + 60_000, "麻烦发我")];
    const wrap = (issue, sameAs = []) => JSON.stringify({ issues: [issue], sameAs });
    const good = { type: "inquiry", title: "要尺码表", summary: "客户询问尺码表", customers: ["Li"], severity: "high", anchorMessageId: "a", evidenceMessageIds: ["a"] };

    assert.equal(parseExtractionOutput(JSON.stringify({ issues: "x" })), null);
    assert.equal(parseExtractionOutput(JSON.stringify({ issues: [null] }), batch), null);
    assert.equal(parseExtractionOutput(wrap({ ...good, type: "urgent" }), batch), null);
    assert.equal(parseExtractionOutput(wrap({ ...good, title: "" }), batch), null);
    assert.equal(parseExtractionOutput(wrap({ ...good, title: "t".repeat(121) }), batch), null);
    assert.equal(parseExtractionOutput(wrap({ ...good, summary: "s".repeat(401) }), batch), null);
    assert.equal(parseExtractionOutput(wrap({ ...good, anchorMessageId: "not-in-batch" }), batch), null);

    const parsed = parseExtractionOutput(wrap(
      { ...good, customers: ["Li", 42, "Wang"], severity: "urgent", evidenceMessageIds: ["a", "not-in-batch", 7, "b"] },
      [{ index: 0, existingIssueId: "i1" }, { index: "x", existingIssueId: "i2" }, "junk"],
    ), batch);
    assert.deepEqual(parsed.issues[0].evidenceMessageIds, ["a", "b"]);
    assert.deepEqual(parsed.issues[0].customers, ["Li", "Wang"]);
    assert.equal(parsed.issues[0].severity, "normal");
    assert.equal(parsed.issues[0].doubt, false);
    assert.deepEqual(parsed.sameAs, [{ index: 0, existingIssueId: "i1" }]);

    const low = parseExtractionOutput(wrap({ ...good, severity: "low" }), batch);
    assert.equal(low.issues[0].severity, "low");

    const unbatched = parseExtractionOutput(wrap({ ...good, anchorMessageId: "elsewhere", evidenceMessageIds: ["elsewhere", 3] }));
    assert.deepEqual(unbatched.issues[0].evidenceMessageIds, ["elsewhere"]);
  });
});

test("merge reuses an existing issue when the model points at it", async () => {
  await withModules(({ mergeExtraction }) => {
    const open = [{ id: "i1", sessionId: "s1", type: "inquiry", title: "要尺码表" }];
    const batch = [msg("a", "Li", false, T0, "有尺码表吗")];
    const output = { issues: [{ type: "inquiry", title: "要尺码表", summary: "s", customers: ["Li"], anchorMessageId: "a", evidenceMessageIds: ["a"] }], sameAs: [{ index: 0, existingIssueId: "i1" }] };
    const merged = mergeExtraction({ output, openIssues: open });
    assert.equal(merged.create.length, 0);
    assert.equal(merged.merge[0].issueId, "i1");
  });
});

test("merge falls back from sameAs to title similarity to create", async () => {
  await withModules(({ mergeExtraction }) => {
    const open = [{ id: "i1", type: "inquiry", title: "尺码表发我一下", anchorMessageId: "a" }];
    const draft = { type: "inquiry", title: "帮我发一下尺码表", summary: "s", customers: ["Li"], anchorMessageId: "b", evidenceMessageIds: ["b"], doubt: false };

    const similar = mergeExtraction({ output: { issues: [draft], sameAs: [] }, openIssues: open });
    assert.equal(similar.create.length, 0);
    assert.equal(similar.merge[0].issueId, "i1");
    assert.equal(similar.merge[0].draft.title, draft.title);

    const differentType = mergeExtraction({ output: { issues: [{ ...draft, type: "price" }], sameAs: [] }, openIssues: open });
    assert.equal(differentType.merge.length, 0);
    assert.equal(differentType.create.length, 1);

    const dangling = mergeExtraction({ output: { issues: [draft], sameAs: [{ index: 0, existingIssueId: "nope" }] }, openIssues: [] });
    assert.equal(dangling.create.length, 1);
    assert.equal(dangling.merge.length, 0);
  });
});

test("the extraction prompt uses flat semantics and omits system events", async () => {
  await withModules(({ buildExtractionPrompt }) => {
    const messages = [
      {
        id: "m1",
        sessionId: "s1",
        sender: "客户",
        kind: "other",
        text: "在吗",
        createdAt: T0,
        lastMessageIsSend: false,
        displayText: "[quote 客服: 报价单已发] 在吗",
      },
      {
        id: "m2",
        sessionId: "s1",
        sender: "系统",
        kind: "other",
        text: "你撤回了一条消息",
        createdAt: T0 + 1,
        system: { text: "你撤回了一条消息" },
        displayText: "[system] 你撤回了一条消息",
      },
    ];
    const prompt = buildExtractionPrompt({ messages, openIssues: [] });
    assert.ok(prompt.user.includes("[m1] "), "each line names its message id");
    assert.match(
      prompt.system,
      /message id/i,
      "the contract tells the model where the anchor/evidence ids come from",
    );
    assert.ok(prompt.user.includes("[quote 客服: 报价单已发] 在吗"));
    assert.ok(
      prompt.system.includes("[quote]"),
      "the system prompt names the semantic markers",
    );
    assert.ok(!prompt.user.includes("你撤回了一条消息"), "system events never reach extraction");
  });
});

test("the extraction prompt keeps the newest tail and appends open issues after the messages", async () => {
  await withModules(({ buildExtractionPrompt }) => {
    const messages = [msg("a", "Li", false, T0, "第一行很长很长很长"), msg("b", "Me", true, T0 + 1000, "第二行")];
    const open = [{ id: "i1", type: "inquiry", title: "要尺码表", anchorMessageId: "a" }];
    const prompt = buildExtractionPrompt({ messages, openIssues: open });
    assert.ok(prompt.system.includes("strict JSON"));
    assert.ok(prompt.user.includes("[a] "), "the anchor id is in the prompt");
    assert.ok(prompt.user.includes("[b] "), "the reply id is in the prompt");
    assert.ok(prompt.user.includes("| Me (me) |"));
    assert.ok(prompt.user.endsWith("i1 | inquiry | 要尺码表 | anchor: a"));

    const bounded = buildExtractionPrompt({ messages, openIssues: [], maxChars: 20 });
    assert.equal(bounded.user.length, 20);
    assert.ok(bounded.user.endsWith("第二行"));
    assert.ok(!bounded.user.includes("第一行"), "the oldest lines are dropped first");
    assert.ok(!bounded.user.includes("Open issues:"));
  });
});

test("the keyword fallback produces a doubt issue for a trailing customer ask", async () => {
  await withModules(({ ruleExtraction }) => {
    const drafts = ruleExtraction([msg("a", "Li", false, T0, "这个还有货吗？")]);
    assert.equal(drafts.length, 1);
    assert.equal(drafts[0].doubt, true);
    assert.equal(drafts[0].type, "inquiry");
  });
});

test("the keyword fallback only reads the last non-own message", async () => {
  await withModules(({ ruleExtraction }) => {
    assert.deepEqual(ruleExtraction([]), []);
    assert.deepEqual(ruleExtraction([msg("a", "Li", false, T0, "今天天气不错")]), []);
    const drafts = ruleExtraction([msg("a", "Li", false, T0, "有尺码表吗"), msg("b", "Me", true, T0 + 1000, "有货")]);
    assert.equal(drafts.length, 1);
    assert.equal(drafts[0].anchorMessageId, "a");
    assert.equal(drafts[0].type, "inquiry");
    assert.deepEqual(drafts[0].evidenceMessageIds, ["a"]);
    assert.deepEqual(ruleExtraction([msg("a", "Li", false, T0, "有尺码表吗"), msg("b", "Li", false, T0 + 1000, "好的")]), []);
  });
});
