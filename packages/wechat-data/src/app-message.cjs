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
  // A quote embeds another appmsg inside its refermsg CDATA. The outer
  // fragment therefore ends at the LAST closing tag, not the first one, or
  // the quote parser would lose the refermsg entirely.
  const lower = raw.toLowerCase();
  const start = lower.indexOf("<appmsg");
  if (start < 0) return null;
  const end = lower.lastIndexOf("</appmsg>");
  if (end < start) return null;
  return raw.slice(start, end + "</appmsg>".length);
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

/** Plain text from a bounded XML fragment: tags, CDATA and entities removed. */
function stripXmlToText(value) {
  return decodeXmlEntities(
    String(value ?? "")
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(?:p|div|li|h\d)>/gi, "\n")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}

const QUOTE_SENDER_MAX = 100;
const QUOTE_TEXT_MAX = 400;
const FORWARD_TITLE_MAX = 200;
const FORWARD_PREVIEW_ITEMS = 3;
const FORWARD_PREVIEW_MAX = 100;
const FORWARD_COUNT_MAX = 10_000;
const APP_TITLE_MAX = 200;
const APP_DESCRIPTION_MAX = 1000;
const SYSTEM_TEXT_MAX = 1000;
const DISPLAY_TEXT_MAX = 2000;

/**
 * A reply's quoted message. The outer appmsg title is the reply text; the
 * `refermsg` fragment carries only the quoted side. Returns null when the
 * message is not a quote or the quoted side has no usable sender/text.
 */
function parseQuote(rawContent) {
  const appmsg = appmsgFragment(rawContent);
  if (!appmsg) return null;
  const refer = /<refermsg>([\s\S]*?)<\/refermsg>/i.exec(appmsg)?.[1];
  if (!refer) return null;
  const sender =
    readAppXmlValue(refer, "displayname") || readAppXmlValue(refer, "fromusr");
  const text = stripXmlToText(readAppXmlValue(refer, "content"));
  if (!sender || !text) return null;
  const reply = stripXmlToText(
    readAppXmlValue(appmsg, "title") || readAppXmlValue(appmsg, "des"),
  );
  return {
    quote: {
      sender: truncate(sender, QUOTE_SENDER_MAX),
      text: truncate(text, QUOTE_TEXT_MAX),
    },
    text: truncate(reply, DISPLAY_TEXT_MAX),
  };
}

/**
 * One merged-forward card, first level only. Nested recorditems are counted
 * at this level but never parsed; preview entries are bounded and ordered as
 * the sender's record lists them.
 */
function parseForward(rawContent) {
  const appmsg = appmsgFragment(rawContent);
  if (!appmsg || !/<recorditem/i.test(appmsg)) return null;
  const record = /<recorditem[\s\S]*?<\/recorditem>/i.exec(appmsg)?.[0] ?? appmsg;
  const title = stripXmlToText(
    readAppXmlValue(appmsg, "title") || readAppXmlValue(record, "title"),
  );
  const declared = /<datalist[^>]*\bcount\s*=\s*["'](\d{1,6})["']/i.exec(record)?.[1];
  const descriptions = [...record.matchAll(/<datadesc>([\s\S]*?)<\/datadesc>/gi)]
    .map((match) => stripXmlToText(match[1]))
    .filter(Boolean);
  const count = Math.min(
    FORWARD_COUNT_MAX,
    Math.max(
      declared ? Number(declared) : 0,
      descriptions.length,
      /<dataitem\b/gi.test(record) ? (record.match(/<dataitem\b/gi) ?? []).length : 0,
    ),
  );
  if (!Number.isFinite(count) || count <= 0) return null;
  return {
    forward: {
      ...(title ? { title: truncate(title, FORWARD_TITLE_MAX) } : {}),
      count,
      preview: descriptions
        .slice(0, FORWARD_PREVIEW_ITEMS)
        .map((text) => truncate(text, FORWARD_PREVIEW_MAX)),
    },
    text: truncate(title, DISPLAY_TEXT_MAX),
  };
}

const APP_TYPE_LABELS = {
  2000: "transfer",
  2001: "red_packet",
  2003: "red_packet",
  33: "mini_program",
  36: "mini_program",
  63: "live",
  48: "video_channel",
};

/**
 * A transfer / red-packet / mini-program / live card. The parser keeps only
 * local text (title, description, amount/status) and never a remote URL.
 */
function parseAppMessage(rawContent) {
  const appmsg = appmsgFragment(rawContent);
  if (!appmsg) return null;
  const type = APP_TYPE_LABELS[Number(appmsgType(appmsg))];
  if (!type) return null;
  const title = stripXmlToText(readAppXmlValue(appmsg, "title"));
  const description = stripXmlToText(
    readAppXmlValue(appmsg, "des") ||
      readAppXmlValue(appmsg, "feedesc") ||
      readAppXmlValue(appmsg, "pay_memo") ||
      readAppXmlValue(appmsg, "sendertitle"),
  );
  if (!title && !description) return null;
  return {
    app: {
      type,
      ...(title ? { title: truncate(title, APP_TITLE_MAX) } : {}),
      ...(description
        ? { description: truncate(description, APP_DESCRIPTION_MAX) }
        : {}),
    },
    text: truncate(title || description, DISPLAY_TEXT_MAX),
  };
}

/** A system event's plain text, never its XML envelope. */
function parseSystemText(rawContent) {
  const text = stripXmlToText(rawContent);
  return text ? truncate(text, SYSTEM_TEXT_MAX) : null;
}

/**
 * Compose the flat semantic line for AI tools and other non-rich consumers.
 * Labels are protocol markers, not localized UI copy: the renderer uses the
 * structured fields and its own catalog instead.
 */
function composeDisplayText(message) {
  const text = truncate(String(message?.text ?? ""), DISPLAY_TEXT_MAX);
  if (message?.quote) {
    return truncate(
      `[quote ${message.quote.sender}: ${message.quote.text}] ${text}`,
      DISPLAY_TEXT_MAX,
    );
  }
  if (message?.forward) {
    const title = message.forward.title ? `: ${message.forward.title}` : "";
    return truncate(
      `[forward ${message.forward.count}${title}] ${message.forward.preview.join(" / ")}`,
      DISPLAY_TEXT_MAX,
    );
  }
  if (message?.system) {
    return truncate(`[system] ${message.system.text}`, DISPLAY_TEXT_MAX);
  }
  if (message?.app) {
    const detail = [message.app.title, message.app.description]
      .filter(Boolean)
      .join(" · ");
    return truncate(`[${message.app.type}] ${detail}`, DISPLAY_TEXT_MAX);
  }
  if (message?.sticker) return "[sticker]";
  return text;
}

module.exports = {
  decodeXmlEntities,
  readAppXmlValue,
  parseAppCard,
  parseFileCard,
  parseVideoDurationSec,
  stripXmlToText,
  parseQuote,
  parseForward,
  parseAppMessage,
  parseSystemText,
  composeDisplayText,
};
