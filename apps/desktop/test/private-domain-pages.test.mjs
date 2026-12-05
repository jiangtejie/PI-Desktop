import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

register(pathToFileURL(join(import.meta.dirname, "helpers/ts-import-hooks.mjs")));

const {
  DEFAULT_PRIVATE_DOMAIN_PAGE,
  PRIVATE_DOMAIN_PAGES,
  isPrivateDomainPage,
} = await import("../src/lib/private-domain-pages.ts");

test("private-domain page guard accepts exactly the product destinations", () => {
  for (const page of PRIVATE_DOMAIN_PAGES) assert.equal(isPrivateDomainPage(page), true);
  for (const page of ["chat", "scheduled", "plugins", "pluginView", "more", ""]) {
    assert.equal(isPrivateDomainPage(page), false);
  }
});

test("the product opens on Conversations", () => {
  assert.equal(DEFAULT_PRIVATE_DOMAIN_PAGE, "conversations");
});
