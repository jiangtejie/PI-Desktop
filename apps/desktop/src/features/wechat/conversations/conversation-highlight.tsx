import { Fragment } from "react";

/**
 * Search-match highlighting for the Conversations column.
 *
 * The query is literal text, never a pattern: metacharacters are escaped, so
 * a query like `a.b` marks only `a.b`. Matching is case-insensitive and
 * bounded to the first 50 occurrences; the rest of the text stays unmarked so
 * a one-letter query cannot flood a long row. Segments always concatenate to
 * the original text, and rendering only emits React text nodes inside
 * `<mark>`, so a title or snippet can never inject markup.
 */
export type HighlightSegment = {
  text: string;
  match: boolean;
};

const MAX_HIGHLIGHT_MATCHES = 50;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function highlightSegments(
  text: string,
  query: string,
): HighlightSegment[] {
  if (text.length === 0) {
    return [];
  }
  const needle = query.trim();
  if (needle.length === 0) {
    return [{ text, match: false }];
  }
  const pattern = new RegExp(escapeRegExp(needle), "gi");
  const segments: HighlightSegment[] = [];
  let cursor = 0;
  let matches = 0;
  let found = pattern.exec(text);
  while (found !== null && matches < MAX_HIGHLIGHT_MATCHES) {
    if (found.index > cursor) {
      segments.push({ text: text.slice(cursor, found.index), match: false });
    }
    segments.push({ text: found[0], match: true });
    cursor = found.index + found[0].length;
    matches += 1;
    found = pattern.exec(text);
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), match: false });
  }
  return segments;
}

export function HighlightedText({
  text,
  query,
}: {
  text: string;
  query: string;
}) {
  if (query.trim().length === 0) {
    return <>{text}</>;
  }
  return (
    <>
      {highlightSegments(text, query).map((segment, index) =>
        segment.match ? (
          <mark className="conversation-search-mark" key={index}>
            {segment.text}
          </mark>
        ) : (
          <Fragment key={index}>{segment.text}</Fragment>
        ),
      )}
    </>
  );
}
