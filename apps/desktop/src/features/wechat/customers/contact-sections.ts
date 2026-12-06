import type { WechatContactSummary } from "@pi-desktop/shared";

/**
 * WeChat-like directory sections.
 *
 * Group chats and official accounts come first as separate sections, then
 * direct contacts under their pinyin letter (A–Z, with "#" last). The service
 * supplies WeChat's own `sortLetter`/`sortKey` when the contact table carries
 * those columns; a Latin fallback derives the letter from the display name,
 * and anything else lands in "#" rather than inventing a pinyin initial.
 */
export type ContactSection =
  | { id: "groups"; kind: "group"; contacts: WechatContactSummary[] }
  | { id: "official"; kind: "official"; contacts: WechatContactSummary[] }
  | { id: string; kind: "letter"; letter: string; contacts: WechatContactSummary[] };

const SORTER = new Intl.Collator(["zh-Hans-u-co-pinyin", "en"], {
  sensitivity: "base",
  numeric: true,
});

function sortContacts(contacts: WechatContactSummary[]): WechatContactSummary[] {
  return [...contacts].sort(
    (left, right) =>
      SORTER.compare(left.sortKey || left.displayName, right.sortKey || right.displayName) ||
      SORTER.compare(left.displayName, right.displayName),
  );
}

function contactLetter(contact: WechatContactSummary): string {
  const supplied = String(contact.sortLetter ?? "").trim().toUpperCase();
  if (/^[A-Z]$/.test(supplied[0] ?? "")) return supplied[0];
  const first = contact.displayName.trim()[0] ?? "";
  return /^[A-Za-z]$/.test(first) ? first.toUpperCase() : "#";
}

export function buildContactSections(
  contacts: WechatContactSummary[],
): ContactSection[] {
  const groups = sortContacts(contacts.filter((contact) => contact.kind === "group"));
  const official = sortContacts(
    contacts.filter((contact) => contact.kind === "official"),
  );
  const direct = sortContacts(
    contacts.filter(
      (contact) => contact.kind !== "group" && contact.kind !== "official",
    ),
  );
  const sections: ContactSection[] = [];
  if (groups.length > 0) {
    sections.push({ id: "groups", kind: "group", contacts: groups });
  }
  if (official.length > 0) {
    sections.push({ id: "official", kind: "official", contacts: official });
  }
  const byLetter = new Map<string, WechatContactSummary[]>();
  for (const contact of direct) {
    const letter = contactLetter(contact);
    const rows = byLetter.get(letter) ?? [];
    rows.push(contact);
    byLetter.set(letter, rows);
  }
  const letters = [...byLetter.keys()].sort((left, right) => {
    if (left === "#") return 1;
    if (right === "#") return -1;
    return left.localeCompare(right);
  });
  for (const letter of letters) {
    sections.push({
      id: `letter-${letter}`,
      kind: "letter",
      letter,
      contacts: byLetter.get(letter) ?? [],
    });
  }
  return sections;
}
