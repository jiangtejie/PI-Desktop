import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

register(pathToFileURL(join(import.meta.dirname, "helpers/ts-import-hooks.mjs")));
const { buildContactSections } = await import(
  "../src/features/wechat/customers/contact-sections.ts"
);
const { isRenderableContactAvatar } = await import(
  "../src/features/wechat/customers/use-contact-avatar.ts"
);

const contact = (id, displayName, overrides = {}) => ({
  id,
  username: id,
  displayName,
  ...overrides,
});

test("sections put groups and official accounts before pinyin letters", () => {
  const sections = buildContactSections([
    contact("gh_1", "Official B", { kind: "official", sortKey: "Official B" }),
    contact("wxid_z", "张三", { kind: "direct", sortLetter: "Z", sortKey: "zhang san" }),
    contact("group_1", "Group B", { kind: "group", sortKey: "Group B" }),
    contact("wxid_a", "Alice", { kind: "direct", sortLetter: "A", sortKey: "alice" }),
    contact("wxid_hash", "数字客户", { kind: "direct", sortLetter: "#", sortKey: "0" }),
    contact("gh_2", "Official A", { kind: "official", sortKey: "Official A" }),
    contact("group_2", "Group A", { kind: "group", sortKey: "Group A" }),
  ]);
  assert.deepEqual(
    sections.map((section) =>
      section.kind === "letter" ? section.letter : section.kind,
    ),
    ["group", "official", "A", "Z", "#"],
  );
  assert.deepEqual(
    sections[0].contacts.map((row) => row.id),
    ["group_2", "group_1"],
    "groups sort by their sort key",
  );
  assert.deepEqual(
    sections[1].contacts.map((row) => row.id),
    ["gh_2", "gh_1"],
    "official accounts sort by their sort key",
  );
  assert.deepEqual(
    sections[2].contacts.map((row) => row.id),
    ["wxid_a"],
  );
});

test("a missing sort letter falls back to a Latin initial or #", () => {
  const sections = buildContactSections([
    contact("wxid_latin", "alice"),
    contact("wxid_cjk", "张三"),
  ]);
  assert.deepEqual(
    sections.map((section) => (section.kind === "letter" ? section.letter : "?")),
    ["A", "#"],
  );
});

test("avatar payloads are bounded image data URLs", () => {
  const good = {
    mime: "image/png",
    bytes: 24,
    dataUrl: "data:image/png;base64,iVBORw0KGgo=",
  };
  assert.equal(isRenderableContactAvatar(good), true);
  assert.equal(isRenderableContactAvatar(null), false);
  assert.equal(isRenderableContactAvatar({ ...good, mime: "text/html" }), false);
  assert.equal(isRenderableContactAvatar({ ...good, bytes: 0 }), false);
  assert.equal(
    isRenderableContactAvatar({ ...good, bytes: 512 * 1024 + 1 }),
    false,
  );
  assert.equal(
    isRenderableContactAvatar({ ...good, dataUrl: "https://example.invalid/a.png" }),
    false,
  );
});
