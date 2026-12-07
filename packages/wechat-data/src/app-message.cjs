/**
 * Pure parsers for WeChat app messages.
 *
 * An `<appmsg>` message carries the structured payload of a chat card or a
 * file transfer in its raw XML: link cards keep title and body apart, and a
 * file transfer (type 6) names the file, its extension, and its byte size.
 * The XML helpers live here so both rules are testable without a database,
 * a fixture, or a connected account.
 */

const APP_CARD_TITLE_MAX = 200;
const APP_CARD_DESCRIPTION_MAX = 1000;
const FILE_EXTENSION_MAX = 16;

function decodeXmlEntities(text) {
  return String(text ?? "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, "&");
}

/** One CDATA/entity-clean value from the appmsg fragment. */
function readAppXmlValue(xml, tagName) {
  const match = new RegExp(`<${tagName}>([\\s\\S]*?)</${tagName}>`, "i").exec(xml);
  if (!match) return "";
  return decodeXmlEntities(
    match[1]
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
      .replace(/\]\]>/g, ""),
  ).trim();
}

function truncate(value, max) {
  const text = String(value ?? "");
  return text.length > max ? text.slice(0, max) : text;
}

function appmsgType(appmsg) {
  return (
    readAppXmlValue(appmsg, "type") ||
    (/<appmsg[^>]*\stype\s*=\s*["']([^"']*)["']/i.exec(appmsg)?.[1] ?? "")
  );
}

function appmsgFragment(rawContent) {
  const raw = typeof rawContent === "string" ? rawContent : "";
  if (!/<appmsg/i.test(raw)) return null;
  return /<appmsg[\s\S]*?<\/appmsg>/i.exec(raw)?.[0] ?? raw;
}

/**
 * One official-account/link app message as a card. The formatted text keeps a
 * one-line `[链接] title · description`, which is unreadable once the
 * description carries structured lines (a change log, a balance notice); the
 * raw appmsg XML still holds the title and body separately. Only link cards
 * (appmsg type 5/49) become cards; every other app message keeps its text.
 */
function parseAppCard(rawContent) {
  const appmsg = appmsgFragment(rawContent);
  if (!appmsg) return null;
  const type = appmsgType(appmsg);
  if (type !== "5" && type !== "49") return null;
  const title = readAppXmlValue(appmsg, "title");
  if (!title) return null;
  const description = readAppXmlValue(appmsg, "des");
  const card = { title: truncate(title, APP_CARD_TITLE_MAX) };
  if (description) card.description = truncate(description, APP_CARD_DESCRIPTION_MAX);
  return card;
}

/**
 * One file-transfer app message (appmsg type 6) as a bounded card model: the
 * visible name, the lower-case extension, and the declared byte size. A
 * missing or unusable field stays absent instead of guessed; the row then
 * falls back to its plain text.
 */
function parseFileCard(rawContent) {
  const appmsg = appmsgFragment(rawContent);
  if (!appmsg) return null;
  if (appmsgType(appmsg) !== "6") return null;
  const title = readAppXmlValue(appmsg, "title");
  if (!title) return null;
  const file = { name: truncate(title, APP_CARD_TITLE_MAX) };
  const fileext = readAppXmlValue(appmsg, "fileext");
  if (
    fileext.length <= FILE_EXTENSION_MAX &&
    /^[A-Za-z0-9]+$/.test(fileext)
  ) {
    file.extension = fileext.toLowerCase();
  }
  const totalLen = Number(readAppXmlValue(appmsg, "totallen"));
  if (Number.isFinite(totalLen) && totalLen > 0) {
    file.sizeBytes = Math.floor(Math.min(totalLen, Number.MAX_SAFE_INTEGER));
  }
  return file;
}

/**
 * The declared playback length of a video message, in whole seconds.
 *
 * WeChat writes `<videomsg ... playlength="12" .../>`; the attribute is
 * optional, so a missing, non-numeric, zero, or absurd value stays absent and
 * the row simply shows no duration chip.
 */
function parseVideoDurationSec(rawContent) {
  const raw = typeof rawContent === "string" ? rawContent : "";
  const match = /<videomsg[^>]*\splaylength\s*=\s*["'](\d{1,6})["']/i.exec(raw);
  if (!match) return undefined;
  const seconds = Number(match[1]);
  return Number.isFinite(seconds) && seconds > 0 && seconds <= 86_400
    ? seconds
    : undefined;
}

module.exports = {
  decodeXmlEntities,
  readAppXmlValue,
  parseAppCard,
  parseFileCard,
  parseVideoDurationSec,
};
