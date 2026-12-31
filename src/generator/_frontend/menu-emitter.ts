// Menu emitter.
//
// Builds the sidebar's `navSections` of the generated default shell from a
// `ui` block: the caller's DEFAULT sections are MERGED with every custom page
// (a hand-written page with a parameterless route) and with the menu metadata
// (`section` / `label` / `order` / `hidden`) the scaffold macros put on their
// pages.  Returns `undefined` only when that merge is empty, so a caller with
// no default sections of its own keeps its fallback.
//
// The merge is ADDITIVE, never a replacement: a custom page lands in a plain
// "Pages" section, and a default entry whose route a custom page already
// claims is dropped so the frontends whose default is "one link per routed
// page" (angular, phoenix) don't list it twice.

import { navLinkGate } from "../../ir/plan/nav-link-gate.js";
import { replacesShell } from "../../ir/plan/page-frame.js";
import { gateForVisitors } from "../../ir/plan/public-pages.js";
import type { BoundedContextIR, PageIR, UiIR } from "../../ir/types/loom-ir.js";
import { areaQualifiedName, classifyPage, type PageNameCtx } from "../../ir/util/page-kind.js";
import {
  menuMetaIdentityKey,
  menuMetaString as readMenuMetaString,
} from "../../ir/util/page-menu.js";
import { snake } from "../../util/naming.js";
import { routeSegmentFor } from "../../util/storage-names.js";
import {
  humanizePageName,
  messageKey,
  pageKeyPrefix,
  pageNameEntry,
} from "../_walker/i18n-extract.js";
import { renderGateExpr } from "./gate-expr.js";

/** A page's declared `title:` as a plain string, usable as a default menu
 *  label (`link ProjectNew` → "New project", not "ProjectNew").  Only a
 *  string-literal title qualifies — a title that interpolates state/data refs
 *  is a render-time expression, not a static label, so those fall through to
 *  the page name. */
function pageTitleLabel(p: PageIR): string | undefined {
  const t = p.title;
  return t && t.kind === "literal" && t.lit === "string" ? t.value : undefined;
}

/** The catalog key of a page's `title:` literal — the SAME key the page's own
 *  document title renders through (`localizedPageTitle`), so a nav label that
 *  falls back to the title is one translator entry, not a duplicate. */
function pageTitleLabelKey(ui: UiIR, p: PageIR): string | undefined {
  const title = pageTitleLabel(p);
  return title === undefined ? undefined : messageKey(pageKeyPrefix(ui, p), "title", title);
}

/** Options of {@link deriveSidebarFromUi}. */
export interface DeriveSidebarOptions {
  /** A link whose label falls back to the page NAME (no menu-metadata
   *  label, no literal `title:`) carries the page's `name` catalog key and the
   *  humanised name, the pair {@link pageNameEntry} catalogs.  Only the
   *  frontends whose catalog scope lists these pages (the SPA frontends, via
   *  {@link navPageNameFallbacks}) opt in: elsewhere the key would resolve to
   *  nothing. */
  readonly nameLabelKeys?: boolean;
  /** The menu can be on screen with nobody signed in: a public page renders in
   *  the shell (`visitorReach`, `src/ir/plan/public-pages.ts`). */
  readonly visitors?: boolean;
}

/** A page's nav label when nothing authored names it: the page name, with the
 *  `name` catalog key when {@link DeriveSidebarOptions.nameLabelKeys} is on. */
function nameFallback(
  ui: UiIR,
  p: PageIR,
  opts: DeriveSidebarOptions | undefined,
): { label: string; labelKey?: string } {
  const entry = opts?.nameLabelKeys ? pageNameEntry(ui, p) : undefined;
  return entry ? { label: humanizePageName(p.name), labelKey: entry.key } : { label: p.name };
}

/** A single sidebar nav entry — framework-neutral data the React and
 *  Svelte app shells both render (React: NavLink; Svelte: <a>).
 *  Moved here from react/templating/view-models.ts with the menu
 *  emitter; the react module re-exports for its templates. */
export interface NavEntryVM {
  /** Router target path.  For external links this is the legacy
   *  `__external:<url>` sentinel (consumed by the Phoenix sidebar);
   *  React templates branch on `external`/`href` instead. */
  to: string;
  /** True when this entry links to an off-site URL (rendered as a
   *  plain `<a>`/`<Anchor>`, not a React-Router `<NavLink>`). */
  external?: boolean;
  /** The off-site URL for an `external` entry (the `to` sentinel with
   *  its `__external:` prefix stripped). */
  href?: string;
  /** Visible link text. */
  label: string;
  /** The catalog key for {@link label}, when the label is an AUTHORED
   *  string the extraction pass recorded — `page.<Page>.menu.label.<hash>` for
   *  a page's own menu-metadata `label`.  Absent for an emitter-DERIVED label (the
   *  default aggregate/workflow sidebar, a page name used as a fallback): those
   *  are not in the catalog, so translating them would emit a key that resolves
   *  to nothing.  Consumed by `withNavLabelTokens` (`_frontend/nav-labels.ts`). */
  labelKey?: string;
  /** Stable testid for Playwright drivers. */
  testId: string;
  /** Argument list (verbatim) to splice into `isActive(...)` —
   *  e.g. `"/orders"` or `"/workflows", { exact: true }`.  The
   *  exact form is used for index pages whose slug prefix would
   *  otherwise match every per-item child route. */
  activeArgs: string;
  /** Rendered currentUser-only gate condition (e.g.
   *  `currentUser.role === "agent"`) when the linked page declares a
   *  `requires` clause AND the deployable is `auth: ui`.  The App-shell
   *  templates wrap this entry's nav link in `({requiresJs}) ? <link> :
   *  null` so a forbidden page's sidebar link hides at runtime — the
   *  nav-side mirror of the page guard's `<Forbidden/>`.  Absent ⇒ the
   *  link is never gated (rendered unconditionally, byte-identical to
   *  before). */
  requiresJs?: string;
}

/** A grouped sidebar section.  Sections with zero entries are
 *  omitted by the preparers so templates don't need empty-guards. */
export interface NavSectionVM {
  label: string;
  /** Catalog key for the section heading — `page.<Page>.menu.section.<hash>`
   *  from a page's own metadata.  Same contract as {@link NavEntryVM.labelKey}. */
  labelKey?: string;
  entries: NavEntryVM[];
}

/** The section a custom page with no menu metadata lands in.  Emitter-derived (no catalog key), like the default
 *  aggregate/workflow headings. */
const UNSECTIONED_LABEL = "Pages";

/** Whether a page can carry a sidebar link at all: it must have a
 *  parameterless route to navigate to. */
export function isNavigable(p: PageIR): boolean {
  const route = p.route;
  return !!route && !route.includes(":");
}

/** A page a frontend's DEFAULT sidebar links: one with a parameterless route
 *  (`isNavigable`), not hidden by its own
 *  menu metadata (`hidden: true`), and not a create or detail
 *  page of a scaffolded aggregate or workflow — those are reached from their
 *  list, and a detail route's `:id` has no value to link to. */
export function isDefaultNavPage(p: PageIR, pageCtx: PageNameCtx): boolean {
  if (!isNavigable(p) || readMenuMetaBool(p, "hidden")) return false;
  const kind = classifyPage(p, pageCtx).kind;
  return (
    kind !== "aggregate-new" && kind !== "aggregate-detail" && kind !== "workflow-instance-detail"
  );
}

/** Merge a caller's DEFAULT sidebar sections with the sections derived
 *  from the ui's own pages.  Defaults come first (an empty one is
 *  dropped rather than rendering a heading over nothing); a default
 *  entry whose route a page section already claims is dropped so the
 *  page's own label/testid wins; a page section whose label matches a
 *  default's is appended into it, and any other one is appended as a
 *  new section. */
export function mergeNavSections(
  defaults: readonly NavSectionVM[],
  pageSections: readonly NavSectionVM[],
): NavSectionVM[] {
  const claimed = new Set(pageSections.flatMap((s) => s.entries.map((e) => e.to)));
  const out: NavSectionVM[] = [];
  for (const section of defaults) {
    const entries = section.entries.filter((e) => !claimed.has(e.to));
    if (entries.length === 0) continue;
    out.push({ ...section, entries });
  }
  for (const section of pageSections) {
    const sameLabel = out.find((s) => s.label === section.label);
    if (sameLabel) sameLabel.entries = [...sameLabel.entries, ...section.entries];
    else out.push({ ...section });
  }
  return out;
}

/** Build sidebar `navSections` for a ui: the ui's own pages are merged INTO
 *  `defaultSections` (see the merge rule at the top of this file).
 *  Returns `undefined` when nothing at all is derivable — the caller
 *  then keeps whatever fallback it has. */
export function deriveSidebarFromUi(
  ui: UiIR,
  nameCtx: PageNameCtx,
  authUi = false,
  /** The sections the caller would render on its own (the scaffolded
   *  Aggregates/Workflows grouping on react/vue/svelte, one link per
   *  routed page on angular/phoenix).  Omitted ⇒ page-derived sections
   *  only. */
  defaultSections: readonly NavSectionVM[] = [],
  opts?: DeriveSidebarOptions,
): NavSectionVM[] | undefined {
  // The sidebar is the caller's defaults PLUS the ui's own custom
  // (hand-written) pages.  Scaffold-synthesised pages are excluded here because
  // the caller's default sections already represent them — including them
  // again would double every link.  A custom page gets a link (in the
  // `UNSECTIONED_LABEL` section) as long as it is navigable, so a hand-written
  // page is never unreachable from the shell.
  const eligible = ui.pages.filter(
    (p) => classifyPage(p, nameCtx).kind === "custom" && isNavigable(p),
  );
  const defaults = adoptPageMenuMeta(defaultSections, ui);
  if (eligible.length === 0) {
    const defaultsOnly = mergeNavSections(defaults, []);
    return defaultsOnly.length > 0 ? defaultsOnly : undefined;
  }
  // The unsectioned heading is emitter-DERIVED, so — like the default
  // aggregate/workflow headings — it carries no catalog key: no translator
  // ever saw it, and a key that resolves to nothing renders blank.
  const sections: NavSectionVM[] = [
    {
      label: UNSECTIONED_LABEL,
      entries: eligible.map((p): NavEntryVM => {
        const titleLabel = pageTitleLabel(p);
        const fallback = titleLabel === undefined ? nameFallback(ui, p, opts) : undefined;
        const label = titleLabel ?? fallback?.label ?? p.name;
        const tIdAndActive = testIdAndActive(p, nameCtx);
        const labelKey = pageTitleLabelKey(ui, p) ?? fallback?.labelKey;
        return {
          to: p.route ?? "",
          label,
          ...(labelKey ? { labelKey } : {}),
          testId: tIdAndActive.testId,
          activeArgs: tIdAndActive.activeArgs,
          // Hide the nav link when the page's `requires` gate fails (auth: ui).
          ...requiresJsField(p, authUi, opts?.visitors),
        };
      }),
    },
  ];
  const merged = mergeNavSections(defaults, sections);
  return merged.length > 0 ? merged : undefined;
}

/** Key a caller's DEFAULT sections against the `section` / `label` menu
 *  metadata of the pages they link to.  A scaffold page carries that metadata
 *  (`section: "Aggregates", label: "Products"`) and the extraction pass
 *  catalogues it, while the default sidebar is built from the aggregates /
 *  routed pages — so without this step it renders the same words raw.
 *
 *  - An entry whose page's metadata `label` IS the entry's label takes that
 *    label's catalog key.
 *  - An entry whose page names a metadata `section` other than the one it sits
 *    in moves to that section (merged into a same-labelled one, else appended
 *    after the defaults): the one-link-per-page defaults (angular, phoenix)
 *    have a single section, and the page metadata is the grouping.
 *  - A section whose label is the metadata `section` of a page it links takes
 *    that page's section key.
 *  Entries keep their order within a section; empty sections are dropped. */
function adoptPageMenuMeta(defaults: readonly NavSectionVM[], ui: UiIR): NavSectionVM[] {
  const out: NavSectionVM[] = defaults.map((s) => ({ ...s, entries: [] }));
  for (const [i, section] of defaults.entries()) {
    for (const entry of section.entries) {
      const page = entry.external ? undefined : ui.pages.find((p) => p.route === entry.to);
      const metaLabel = page && readMenuMetaString(page, "label");
      const metaSection = page && readMenuMetaString(page, "section");
      const keyed: NavEntryVM =
        page && metaLabel !== undefined && entry.label === metaLabel && !entry.labelKey
          ? {
              ...entry,
              labelKey:
                menuMetaIdentityKey(page, "label") ??
                messageKey(pageKeyPrefix(ui, page), "menu.label", metaLabel),
            }
          : entry;
      let target = out[i]!;
      if (metaSection && metaSection !== section.label) {
        const existing = out.find((s) => s.label === metaSection);
        target = existing ?? { label: metaSection, entries: [] };
        if (!existing) out.push(target);
      }
      target.entries.push(keyed);
      if (page && metaSection && target.label === metaSection && !target.labelKey) {
        target.labelKey =
          menuMetaIdentityKey(page, "section") ??
          messageKey(pageKeyPrefix(ui, page), "menu.section", metaSection);
      }
    }
  }
  return out.filter((s) => s.entries.length > 0);
}

/** The runtime condition a sidebar entry for `page` renders behind, as the
 *  entry's `requiresJs` field (absent when the link is always shown). */
export function requiresJsField(
  page: PageIR,
  authUi: boolean,
  /** The menu can be on screen with nobody signed in. */
  visitors = false,
): { requiresJs?: string } {
  const gate = navLinkGate(page, authUi);
  if (!gate) return {};
  return { requiresJs: renderGateExpr(visitors ? gateForVisitors(gate) : gate, "currentUser") };
}

/** The pages whose nav link falls back to the page NAME under
 *  {@link DeriveSidebarOptions.nameLabelKeys} — exactly the pages whose `name`
 *  catalog entry the emitted nav reads, so the catalog scope and the shell
 *  cannot disagree.  Derived from the same sidebar the shell renders (no
 *  default sections: those are scaffold-labelled, never name-labelled). */
export function navPageNameFallbacks(ui: UiIR, nameCtx: PageNameCtx): PageIR[] {
  if (replacesShell(ui)) return [];
  const out = new Set<PageIR>();
  const sections = deriveSidebarFromUi(ui, nameCtx, false, [], { nameLabelKeys: true }) ?? [];
  for (const entry of sections.flatMap((s) => s.entries)) {
    if (entry.external || !entry.labelKey) continue;
    for (const page of ui.pages) {
      if (page.route === entry.to && pageNameEntry(ui, page)?.key === entry.labelKey) out.add(page);
    }
  }
  return [...out];
}

/** {@link navPageNameFallbacks} over the contexts a frontend serves — the
 *  catalog-scope entry the SPA generators and `system/i18n-catalog.ts` share. */
export function navPageNameFallbacksFor(
  ui: UiIR,
  contexts: readonly Pick<BoundedContextIR, "aggregates" | "workflows">[],
): PageIR[] {
  return navPageNameFallbacks(ui, {
    aggregateNames: contexts.flatMap((c) => c.aggregates.map((a) => a.name)),
    workflowNames: contexts.flatMap((c) => c.workflows.map((w) => w.name)),
  });
}

function testIdAndActive(
  page: PageIR,
  nameCtx: PageNameCtx,
): {
  testId: string;
  activeArgs: string;
} {
  const route = page.route ?? "";
  const kind = classifyPage(page, nameCtx);
  switch (kind.kind) {
    case "aggregate-list": {
      const slug = routeSegmentFor(kind.aggregateName);
      return {
        testId: `nav-${slug}`,
        activeArgs: JSON.stringify(`/${slug}`),
      };
    }
    case "aggregate-new":
    case "aggregate-detail": {
      const slug = routeSegmentFor(kind.aggregateName);
      return {
        testId: `nav-${slug}-${kind.kind === "aggregate-new" ? "new" : "detail"}`,
        activeArgs: JSON.stringify(route),
      };
    }
    case "workflow-form": {
      const slug = snake(kind.workflowName);
      return {
        testId: `nav-workflow-${slug}`,
        activeArgs: JSON.stringify(`/workflows/${slug}`),
      };
    }
    case "workflows-index":
      return {
        testId: "nav-workflows",
        activeArgs: `"/workflows", { exact: true }`,
      };
    case "home":
      return { testId: "nav-home", activeArgs: `"/", { exact: true }` };
    default: {
      // Explicit page (no archetype) — use the page's AREA-QUALIFIED name as
      // the testid suffix and exact-match the route.  The bare name is unique
      // only within one area, so two `page Dashboard` blocks in sibling areas
      // both produced `nav-dashboard` and every page object / e2e locator
      // built on it matched two links (Playwright strict mode: ambiguous).
      return {
        testId: `nav-${snake(areaQualifiedName(page))}`,
        activeArgs: route ? JSON.stringify(route) : `""`,
      };
    }
  }
}

function readMenuMetaBool(page: PageIR, key: string): boolean | undefined {
  const meta = page.menuMeta;
  if (!meta) return undefined;
  const entry = meta.entries.find((e) => e.name === key);
  if (!entry) return undefined;
  if (entry.value.kind !== "literal" || entry.value.lit !== "bool") return undefined;
  return entry.value.value === "true";
}
