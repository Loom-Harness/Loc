// Page menu-metadata readers, shared by the sidebar derivation
// (`_frontend/menu-emitter.ts`) and the catalog extraction
// (`_walker/i18n-extract.ts`).  The two must agree on which page metadata a
// sidebar actually renders: the extraction catalogues a page's `menu` label /
// section only where some sidebar reads it, so a key the sidebar never reads
// is never minted.

import type { PageIR } from "../types/loom-ir.js";

/** A page's menu-metadata text entry (`section` / `label`): a string
 *  literal, or the English default of a `label(…)` / `plural(…)` call. */
export function menuMetaString(page: PageIR, key: string): string | undefined {
  const entry = page.menuMeta?.entries.find((e) => e.name === key);
  if (!entry) return undefined;
  if (entry.value.kind === "modelText") return entry.value.defaultText;
  if (entry.value.kind !== "literal" || entry.value.lit !== "string") return undefined;
  return entry.value.value;
}

/** The model-identity catalog key of a page's `label(…)` menu-metadata entry,
 *  or undefined when the entry is absent or a plain literal (whose key is the
 *  page-scoped content hash instead). */
export function menuMetaIdentityKey(page: PageIR, key: string): string | undefined {
  const entry = page.menuMeta?.entries.find((e) => e.name === key);
  return entry?.value.kind === "modelText" ? entry.value.key : undefined;
}
