// The app's navigation, `lib/nav_menu.dart`: the derived default rendered as a
// navigation drawer every page's app bar opens.
//
// The section/link layout, labels and catalog keys come from the SAME shared
// derivation the JS frontends' sidebars render (`_frontend/menu-emitter.ts`
// `deriveSidebarFromUi`), so a label reads identically everywhere and its
// catalog key is the one the catalog carries.  Under `auth: ui` a link to a
// page with a `requires` gate renders only for a principal the gate admits —
// the nav mirror of the page's own `ForbiddenView`, evaluated by the same
// `renderFlutterGate`.
//
// The links are the ui's routed pages that carry a nav entry — every
// parameterless page not hidden by its `hidden` menu metadata (so a scaffolded
// List and Workflow page, but not its New / Detail pages) — grouped by the
// pages' own `section` / `label` metadata through the same merge the web
// sidebars use, with the custom pages merged in.  Home is the first entry.  An
// external link has no in-app route and the generated app carries no URL
// launcher, so it renders its label with the URL as a tooltip.
//
// Under `auth: ui` the drawer ends with a Sign out entry, shown while a session
// exists.

import type { PageIR, UiIR } from "../../ir/types/loom-ir.js";
import { type PageNameCtx, pageEmitName } from "../../ir/util/page-kind.js";
import { menuMetaString } from "../../ir/util/page-menu.js";
import { lines } from "../../util/code-builder.js";
import { humanize } from "../../util/naming.js";
import {
  deriveSidebarFromUi,
  isDefaultNavPage,
  type NavEntryVM,
  type NavSectionVM,
} from "../_frontend/menu-emitter.js";
import { sourceText } from "../_i18n/source-text.js";
import { renderFlutterGate } from "./auth-gate.js";
import { dartStringLit } from "./i18n.js";

/** The widget every page's `Scaffold(drawer: …)` mounts. */
const FLUTTER_NAV_DRAWER_WIDGET = "__AppNavDrawer";

/** The `Scaffold(...)` lines that mount the nav. */
export function navScaffoldLines(hasNav: boolean): string[] {
  return hasNav ? [`      drawer: const ${FLUTTER_NAV_DRAWER_WIDGET}(),`] : [];
}

/** The default sections handed to `deriveSidebarFromUi`: Home, then one entry per
 *  nav page — each regrouped under its own menu-metadata `section` by the shared
 *  merge. */
function defaultNavSections(ui: UiIR, nameCtx: PageNameCtx): NavSectionVM[] {
  const entry = (p: PageIR, label: string): NavEntryVM => {
    const to = p.route ?? "";
    return { to, label, testId: `nav-${pageEmitName(p, nameCtx)}`, activeArgs: JSON.stringify(to) };
  };
  const home = ui.pages.find((p) => p.route === "/");
  const entries = [
    ...(home ? [entry(home, "Home")] : []),
    ...ui.pages
      .filter((p) => p.route !== "/" && isDefaultNavPage(p, nameCtx))
      .map((p) => entry(p, menuMetaString(p, "label") ?? humanize(pageEmitName(p, nameCtx)))),
  ];
  return entries.length > 0 ? [{ label: "", entries }] : [];
}

/** The nav `lib/nav_menu.dart` carries for a ui, or undefined when there is none
 *  to render. */
export function renderFlutterNav(
  ui: UiIR | undefined,
  nameCtx: PageNameCtx,
  authUi: boolean,
  i18nEnabled: boolean,
): string | undefined {
  if (!ui) return undefined;
  const sections = deriveSidebarFromUi(ui, nameCtx, authUi, defaultNavSections(ui, nameCtx)) ?? [];
  if (sections.every((s) => s.entries.length === 0)) return undefined;
  return renderNavSource(ui, sections, authUi, i18nEnabled);
}

function renderNavSource(
  ui: UiIR,
  sections: readonly NavSectionVM[],
  authUi: boolean,
  i18nEnabled: boolean,
): string {
  let usesT = false;
  const text = (label: string, key: string | undefined): string => {
    if (!(i18nEnabled && key)) return dartStringLit(label);
    usesT = true;
    return `t(${dartStringLit(key)}, ${dartStringLit(sourceText(key, label))})`;
  };
  const pageAt = (route: string): PageIR | undefined => ui.pages.find((p) => p.route === route);

  const pad = "        ";
  const textStyle = "style: Theme.of(context).textTheme.labelSmall";
  // Under `auth: ui` the nav watches the session: a Sign out entry shows while
  // one exists, and a link to a `requires`-gated page shows only for a principal
  // the gate admits.
  const children: string[] = [];
  for (const section of sections) {
    if (section.label) {
      const heading = text(section.label, section.labelKey);
      children.push(
        `${pad}Padding(padding: const EdgeInsets.fromLTRB(16, 16, 16, 4), child: Text(${heading}, ${textStyle})),`,
      );
    }
    for (const entry of section.entries) {
      const label = text(entry.label, entry.labelKey);
      if (entry.external) {
        children.push(
          `${pad}Tooltip(message: ${dartStringLit(entry.href ?? "")}, child: ListTile(title: Text(${label}))),`,
        );
        continue;
      }
      const link = `_navLink(context, ${label}, ${dartStringLit(entry.to)})`;
      const page = pageAt(entry.to);
      if (authUi && page?.requires) {
        children.push(
          `${pad}if (currentUser != null && (${renderFlutterGate(page.requires, "currentUser")})) ${link},`,
        );
      } else {
        children.push(`${pad}${link},`);
      }
    }
  }
  if (authUi) {
    children.push(
      `${pad}if (currentUser != null) const ListTile(title: Text('Sign out'), onTap: signOut),`,
    );
  }

  const widget = FLUTTER_NAV_DRAWER_WIDGET;
  const nav = [
    "/// The ui's navigation drawer: Home, then each section's heading and its links.",
    "/// A link to a `requires`-gated page renders only for a principal the gate",
    "/// admits.",
  ];
  const body = [
    "    return Drawer(",
    "      child: ListView(children: <Widget>[",
    ...children,
    "      ]),",
    "    );",
  ];
  const linkFn = [
    "/// One in-app link: a tile that is its own semantics node (wrapping it would",
    "/// merge the drawer's entries into one); it closes the drawer and navigates by",
    "/// the route the `MaterialApp` registers for the page.",
    "Widget _navLink(BuildContext context, String label, String route) => ListTile(",
    "      title: Text(label),",
    "      onTap: () {",
    "        final navigator = Navigator.of(context);",
    "        navigator.pop();",
    "        navigator.pushNamed(route);",
    "      },",
    "    );",
  ];

  return `${lines(
    "// Auto-generated.  Do not edit by hand.",
    "import 'package:flutter/material.dart';",
    authUi ? "import 'package:flutter_riverpod/flutter_riverpod.dart';" : undefined,
    "",
    authUi ? "import 'auth.dart';" : undefined,
    usesT ? "import 'i18n.dart';" : undefined,
    "",
    ...nav,
    `class ${widget} extends ${authUi ? "ConsumerWidget" : "StatelessWidget"} {`,
    `  const ${widget}({super.key});`,
    "",
    "  @override",
    `  Widget build(BuildContext context${authUi ? ", WidgetRef ref" : ""}) {`,
    authUi ? "    final currentUser = ref.watch(sessionProvider).value;" : undefined,
    ...body,
    "  }",
    "}",
    "",
    ...linkFn,
  )}\n`;
}
