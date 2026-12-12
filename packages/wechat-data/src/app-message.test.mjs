/**
 * App-message XML parsers.
 *
 * The service maps one `<appmsg>` fragment into a link card or a file card;
 * these rules are pure, so every branch is reachable with a synthetic string:
 * no database, no connected account, no fixture rows.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  parseAppCard,
  parseFileCard,
  parseVideoDurationSec,
  readAppXmlValue,
  parseQuote,
  parseForward,
  parseAppMessage,
  parseSystemText,
  composeDisplayText,
} = require("./app-message.cjs");

test("a file transfer yields its name, lower-case extension, and size", () => {
  const xml =
    "<msg><appmsg><title><![CDATA[季度报告.pdf]]></title><type>6</type>" +
    "<appattach><fileext>PDF</fileext><totallen>15360</totallen></appattach></appmsg></msg>";
  assert.deepEqual(parseFileCard(xml), {
    name: "季度报告.pdf",
    extension: "pdf",
    sizeBytes: 15360,
  });
});

test("an unusable file field stays absent instead of guessed", () => {
  const bare =
    "<msg><appmsg><title>明细.xlsx</title><type>6</type></appmsg></msg>";
  assert.deepEqual(parseFileCard(bare), { name: "明细.xlsx" });

  const messy =
    "<msg><appmsg><title>表格</title><type>6</type>" +
    "<appattach><fileext>p df</fileext><totallen>not-a-number</totallen></appattach></appmsg></msg>";
  assert.deepEqual(parseFileCard(messy), { name: "表格" });
});

test("only type-6 app messages are file cards, and a title is required", () => {
  assert.equal(parseFileCard("plain text"), null);
  assert.equal(
    parseFileCard("<msg><appmsg><title>链接</title><type>5</type></appmsg></msg>"),
    null,
  );
  assert.equal(
    parseFileCard("<msg><appmsg><type>6</type></appmsg></msg>"),
    null,
  );
});

test("a long file name is truncated to the card bound", () => {
  const name = "长".repeat(300);
  const file = parseFileCard(
    `<msg><appmsg><title>${name}</title><type>6</type></appmsg></msg>`,
  );
  assert.equal(file.name.length, 200);
});

test("link cards keep their title and multi-line description", () => {
  const xml =
    "<msg><appmsg><title><![CDATA[余额提醒]]></title>" +
    "<des><![CDATA[第一行\n第二行]]></des><type>5</type></appmsg></msg>";
  assert.deepEqual(parseAppCard(xml), {
    title: "余额提醒",
    description: "第一行\n第二行",
  });
  assert.equal(parseAppCard("<msg><appmsg><type>6</type></appmsg></msg>"), null);
});

test("the value reader strips CDATA and decodes entities", () => {
  const xml = "<appmsg><title><![CDATA[A &amp; B]]></title></appmsg>";
  assert.equal(readAppXmlValue(xml, "title"), "A & B");
  assert.equal(readAppXmlValue(xml, "missing"), "");
});

test("a video message yields its declared playback length", () => {
  const xml =
    '<msg><videomsg aeskey="00" md5="abc" length="75" playlength="75" /></msg>';
  assert.equal(parseVideoDurationSec(xml), 75);
  assert.equal(parseVideoDurationSec('<msg><videomsg playlength="4"/></msg>'), 4);
});

test("a missing or absurd playback length stays absent", () => {
  assert.equal(parseVideoDurationSec("<msg><videomsg md5=\"abc\" /></msg>"), undefined);
  assert.equal(parseVideoDurationSec('<msg><videomsg playlength="0"/></msg>'), undefined);
  assert.equal(parseVideoDurationSec('<msg><videomsg playlength="999999"/></msg>'), undefined);
  assert.equal(parseVideoDurationSec('<msg><videomsg playlength="abc"/></msg>'), undefined);
  assert.equal(parseVideoDurationSec("plain text"), undefined);
});

test("a quote keeps the quoted sender/text and the reply text apart", () => {
  const xml =
    "<msg><appmsg><title>收到，下午处理</title><type>57</type>" +
    "<refermsg><displayname>张三</displayname><fromusr>wxid_a</fromusr>" +
    "<content><![CDATA[<msg><appmsg><title>这个型号还有货吗？</title></appmsg></msg>]]></content>" +
    "<type>1</type></refermsg></appmsg></msg>";
  assert.deepEqual(parseQuote(xml), {
    quote: { sender: "张三", text: "这个型号还有货吗？" },
    text: "收到，下午处理",
  });
  assert.equal(parseQuote("<msg><appmsg><title>无引用</title></appmsg></msg>"), null);
});

test("a merged forward exposes only its first-level bounded preview", () => {
  const nested =
    "<recorditem><title>群聊的聊天记录</title><datalist count=\"12\">" +
    "<dataitem><datadesc>第一条</datadesc></dataitem>" +
    "<dataitem><datadesc>第二条</datadesc></dataitem>" +
    "<dataitem><datadesc>第三条</datadesc></dataitem>" +
    "<dataitem><datadesc>第四条</datadesc></dataitem></datalist>" +
    "<recorditem><title>不应递归</title><datadesc>嵌套</datadesc></recorditem></recorditem>";
  const parsed = parseForward(
    `<msg><appmsg><title>聊天记录</title><type>19</type>${nested}</appmsg></msg>`,
  );
  assert.equal(parsed.forward.count, 12);
  assert.equal(parsed.forward.title, "聊天记录");
  assert.deepEqual(parsed.forward.preview, ["第一条", "第二条", "第三条"]);
  assert.equal(parsed.text, "聊天记录");
});

test("transfer/red-packet/mini-program cards keep local text, never a URL", () => {
  const transfer =
    "<msg><appmsg><title>转账</title><des>请收款</des><type>2000</type>" +
    "<url>https://example.invalid/remote</url></appmsg></msg>";
  assert.deepEqual(parseAppMessage(transfer), {
    app: { type: "transfer", title: "转账", description: "请收款" },
    text: "转账",
  });

  const redPacket =
    "<msg><appmsg><title>恭喜发财</title><type>2001</type></appmsg></msg>";
  assert.deepEqual(parseAppMessage(redPacket), {
    app: { type: "red_packet", title: "恭喜发财" },
    text: "恭喜发财",
  });
  assert.equal(
    parseAppMessage("<msg><appmsg><type>5</type><title>链接</title></appmsg></msg>"),
    null,
  );
  assert.equal(JSON.stringify(parseAppMessage(transfer)).includes("example.invalid"), false);
});

test("a system envelope reduces to plain text", () => {
  const xml = '<sysmsg type="revoke"><revokemsg><replacemsg><![CDATA[你撤回了一条消息]]></replacemsg></revokemsg></sysmsg>';
  assert.equal(parseSystemText(xml), "你撤回了一条消息");
  assert.equal(parseSystemText("<sysmsg></sysmsg>"), null);
  assert.equal(parseSystemText("plain notice"), "plain notice");
});

test("the flat display text prefixes semantics without raw XML", () => {
  assert.equal(composeDisplayText({ text: "回复" }), "回复");
  assert.equal(
    composeDisplayText({
      text: "回复",
      quote: { sender: "张三", text: "在吗" },
    }),
    "[quote 张三: 在吗] 回复",
  );
  assert.equal(
    composeDisplayText({
      text: "",
      forward: { title: "记录", count: 2, preview: ["a", "b"] },
    }),
    "[forward 2: 记录] a / b",
  );
  assert.equal(composeDisplayText({ text: "", system: { text: "已撤回" } }), "[system] 已撤回");
  assert.equal(
    composeDisplayText({ text: "", app: { type: "transfer", title: "100 元" } }),
    "[transfer] 100 元",
  );
  assert.equal(composeDisplayText({ text: "", sticker: { animated: true } }), "[sticker]");
});
