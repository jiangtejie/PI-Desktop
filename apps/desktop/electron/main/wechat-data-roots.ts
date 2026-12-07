import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import type { WechatRootList } from "@pi-desktop/shared";

/**
 * Discover WeChat account folders under the default data root.
 *
 * This is a directory-name-only read: it checks which immediate children have
 * a `db_storage` folder and never opens a database or reads a file. The folder
 * name is the opaque id Main resolves on selection; the renderer cannot turn a
 * dropdown choice into an arbitrary path.
 */
export function discoverWechatRoots(documentsPath: string): WechatRootList {
  const baseRoot = path.join(documentsPath, "xwechat_files");
  if (!existsSync(baseRoot)) return { baseRoot: null, roots: [] };
  let entries;
  try {
    entries = readdirSync(baseRoot, { withFileTypes: true });
  } catch {
    return { baseRoot, roots: [] };
  }
  const roots = entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .filter((entry) => existsSync(path.join(baseRoot, entry.name, "db_storage")))
    .map((entry) => ({
      id: entry.name,
      label: entry.name,
      path: path.join(baseRoot, entry.name),
    }))
    .sort((left, right) => left.label.localeCompare(right.label));
  return { baseRoot, roots };
}
