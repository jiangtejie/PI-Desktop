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
const { parseAppCard, parseFileCard, parseVideoDurationSec, readAppXmlValue } = require("./app-message.cjs");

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
