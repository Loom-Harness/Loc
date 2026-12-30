// The frame a `pages(…)` writes around its pages, as visible
// source (`unfold` ejects it):
//
//   component SessionMenu() { action leave() { signOut() }  body: Button { … } }
//   frame: Frame {
//     banner: { start: Anchor { "Shop", to: Home() },
//               end: Group { OrgSwitch { … }, LocaleSwitcher {}, SessionMenu {} } },
//     nav: Nav { NavSection { "Ordering", NavLink { Orders.List(), label: plural(Order) } } }
//   }
//
// An author's own `frame:`
// stands, and nothing is written.
//
// The menu lists the pages the generated shell lists, a section per context (its
// aggregates' lists and workflows), then every page the author wrote that a link
// can open.  Its links
// carry the generated shell's test ids, so an end-to-end suite finds the same
// menu.  A link's gate is its page's own `requires` (`src/ir/plan/nav-link-gate.ts`),
// so none is spelled here.

import type { AstNode } from "langium";
import { apiContexts } from "../../../language/api-subdomain.js";
import { projectNodes } from "../../../language/composed-roots.js";
import { headerCalls } from "../../../language/decl-header.js";
import {
  type Aggregate,
  type Api,
  type BoundedContext,
  isAggregate,
  isArea,
  isBoolLit,
  isBoundedContext,
  isComponent,
  isFrameClause,
  isMacroArgRef,
  isPage,
  isPageMenuMeta,
  isRequiresProp,
  isStore,
  isSystem,
  isUiFunction,
  isWorkflow,
  type Page,
  type UiMember,
  type Workflow,
} from "../../../language/generated/ast.js";
import { constantPageTitle, pageRoute } from "../../../language/page-link.js";
import { type BoundDecl, isBoundDecl } from "../../../language/tenancy-scope.js";
import { apisInScope } from "../../../language/ui-apis.js";
import { uiHosts } from "../../../language/ui-hosts.js";
import { humanize, plural, snake, upperFirst } from "../../../util/naming.js";
import { camelId, opHandler } from "../../../util/openapi-ids.js";
import { MEMBERSHIP_FEED_HANDLER } from "../../../util/principal.js";
import { routeSegmentFor } from "../../../util/storage-names.js";
import type { Expression, MacroFacts, Ui } from "../../api/index.js";
import {
  binaryExpr,
  builderCall,
  callStmt,
  component,
  frameClause,
  memberAccess,
  modelTextExpr,
  nameRefExpr,
  nullLit,
  objectLit,
  originOf,
  stringLit,
  ternaryExpr,
} from "../../api/index.js";
import { homePages } from "./_home.js";
import { pageLink } from "./_links.js";
import { contextHeading, menuSection } from "./_pages.js";

const SESSION_MENU = "SessionMenu";

/** A page of the ui, by the dotted path a typed link names it with. */
interface SitePage {
  readonly path: readonly string[];
  readonly page: Page;
}

/** The `frame:` of `ui` over its own members and the ones being added (`added`),
 *  with the `SessionMenu` component it places; nothing where the ui has a frame
 *  of its own. */
export function defaultFrame(
  ui: Ui,
  added: readonly UiMember[],
  opts: { apis: readonly Api[]; facts?: MacroFacts },
): UiMember[] {
  if (ui.members.some((m) => isFrameClause(m) && !originOf(m))) return [];
  dropMenuMeta(added);
  const own = [...ui.members, ...added];
  // `has home` runs after the pages it links, so its pages are not there yet.
  const home = headerCalls(ui.header).some((c) => c.name === "home");
  const pages = sitePages([own, home ? homePages(ui, own, opts.facts) : []]);
  const signsOut = uiHosts(ui).every((d) => d.auth === "ui");
  const sections = navSections(ui, pages, opts.apis);
  const end = [
    ...orgSwitch(ui, opts),
    builderCall("LocaleSwitcher", []),
    ...(signsOut ? [builderCall(SESSION_MENU, [])] : []),
  ];
  const frame = frameClause(
    builderCall("Frame", [
      {
        name: "banner",
        value: objectLit([
          { name: "start", value: brand(ui, pages) },
          { name: "end", value: builderCall("Group", end.map(child)) },
        ]),
      },
      ...(sections.length > 0
        ? [
            {
              name: "nav",
              value: builderCall("Nav", [
                ...sections.map(child),
                { name: "testid", value: stringLit("nav-sidebar") },
              ]),
            },
          ]
        : []),
    ]),
  );
  return signsOut ? [sessionMenu(pages.some(isPublic)), frame] : [frame];
}

/** The menu entries the scaffolded pages carry for the generated shell's
 *  sidebar, which this frame replaces. */
export function dropMenuMeta(members: readonly unknown[]): void {
  for (const m of members) {
    if (isArea(m)) dropMenuMeta(m.members);
    else if (isPage(m)) m.props = m.props.filter((p) => !isPageMenuMeta(p));
  }
}

const child = (value: Expression): { value: Expression } => ({ value });

/** Shows without sign-in: the page twin of `isPublicPage`
 *  (`src/ir/plan/public-pages.ts`), before lowering. */
function isPublic({ page }: SitePage): boolean {
  const gate = page.props.find(isRequiresProp)?.expr;
  return gate !== undefined && isBoolLit(gate) && gate.value === "true";
}

/** `component SessionMenu() { action leave() { signOut() }  body: Button … }`.
 *  With a public page around it nobody may be signed in, and it offers the
 *  sign-in then. */
function sessionMenu(visitors: boolean): UiMember {
  const button = (text: string, onClick: string, testid: string): Expression =>
    builderCall("Button", [
      { value: stringLit(text) },
      { name: "onClick", value: nameRefExpr(onClick) },
      { name: "variant", value: stringLit("secondary") },
      { name: "testid", value: stringLit(testid) },
    ]);
  const leave = { name: "leave", stmts: [callStmt(["signOut"])] };
  const signOut = button("Sign out", "leave", "sign-out");
  if (!visitors) return component({ name: SESSION_MENU, actions: [leave], body: signOut });
  return component({
    name: SESSION_MENU,
    actions: [leave, { name: "enter", stmts: [callStmt(["signIn"])] }],
    body: ternaryExpr(
      binaryExpr(nameRefExpr("currentUser"), "==", nullLit()),
      button("Sign in", "enter", "sign-in"),
      signOut,
    ),
  });
}

/** The system's name, linking to the landing page when the ui has one. */
function brand(ui: Ui, pages: readonly SitePage[]): Expression {
  const system = projectNodes(ui).find(isSystem);
  const name = stringLit(humanize(system?.name ?? ui.name));
  const landing = pages.find((p) => pageRoute(p.page) === "/" && opens(p) && nameable(ui, p));
  return landing
    ? builderCall("Anchor", [{ value: name }, { name: "to", value: pageLink(landing.path) }])
    : builderCall("Text", [{ value: name }]);
}

/** `OrgSwitch { mine: …, others: … }` when the ui's apis route both reads of one
 *  tenancy: the caller's memberships and the search of its registry.  A backend
 *  that takes its tenant from the path names it in the address, which the
 *  switcher does not drive. */
function orgSwitch(ui: Ui, opts: { apis: readonly Api[]; facts?: MacroFacts }): Expression[] {
  const byPath = uiHosts(ui).some((d) => {
    const target = d.targets?.$refText;
    const backend = target
      ? projectNodes(ui).find(
          (n) => n.$type === "Deployable" && (n as { name?: string }).name === target,
        )
      : d;
    return (backend as { tenant?: { via?: string } } | undefined)?.tenant?.via === "path";
  });
  if (byPath) return [];
  // The ui's apis say which tenancy it serves, in a project that declares several.
  const routed = (
    owners: readonly BoundDecl[] | undefined,
    handler: (owner: string) => string,
  ): Expression | undefined => {
    const reads = [...(owners ?? [])].flatMap(
      (o) => readRoutedBy(opts.apis, o, handler(o.name)) ?? [],
    );
    return reads.length === 1 ? reads[0] : undefined;
  };
  const mine = routed(opts.facts?.memberships, () => MEMBERSHIP_FEED_HANDLER);
  const others = routed(opts.facts?.registries, (registry) => `Search${plural(registry)}`);
  return mine && others
    ? [
        builderCall("OrgSwitch", [
          { name: "mine", value: mine },
          { name: "others", value: others },
        ]),
      ]
    : [];
}

/** `<Api>.<handler>` for the first api that routes `handler`, a query handler in
 *  the context of aggregate `owner`: by a route of its own, or through the
 *  `has routes(of: …)` that will write one. */
function readRoutedBy(
  apis: readonly Api[],
  owner: BoundDecl,
  handler: string,
): Expression | undefined {
  const holds = (ctx: BoundedContext): boolean =>
    ctx.members.some((m) => isAggregate(m) && isBoundDecl(m, owner)) &&
    ctx.members.some((m) => m.$type === "QueryHandler" && (m as { name: string }).name === handler);
  const api = apis.find((a) => {
    const ctx = apiContexts(a).find(holds);
    if (!ctx) return false;
    const written = (a.routes ?? []).some((r) => r.sends?.record === upperFirst(handler));
    const subdomain = (ctx.$container as { name?: string }).name;
    return written || headerCalls(a.header).some((c) => routesOf(c) === subdomain);
  });
  return api && memberAccess(nameRefExpr(api.name), camelId(opHandler(handler)));
}

/** The subdomain a `routes(of: S)` call names. */
function routesOf(call: ReturnType<typeof headerCalls>[number]): string | undefined {
  if (call.name !== "routes") return undefined;
  const of = call.args.find((a) => a.name === "of")?.value;
  return of && isMacroArgRef(of) ? of.ref : undefined;
}

// ---------------------------------------------------------------------------
// The menu
// ---------------------------------------------------------------------------

/** Every page the ui will have, once each: the author's where a scaffolded page
 *  has the same name in the same area, as the splice keeps it. */
function sitePages(lists: readonly (readonly unknown[])[]): SitePage[] {
  const byPath = new Map<string, SitePage>();
  const visit = (members: readonly unknown[], area: readonly string[]): void => {
    for (const m of members) {
      if (isArea(m)) visit(m.members, [...area, m.name]);
      else if (isPage(m)) {
        const path = [...area, m.name];
        const key = path.join(".");
        if (!byPath.has(key)) byPath.set(key, { path, page: m });
      }
    }
  };
  for (const list of lists) visit(list, []);
  return [...byPath.values()];
}

function navSections(ui: Ui, pages: readonly SitePage[], apis: readonly Api[]): Expression[] {
  const left = new Map(
    pages.filter((p) => opens(p) && pageRoute(p.page) !== "/").map((p) => [p.path.join("."), p]),
  );
  const take = (path: string, label: Expression | undefined, testid: string): Expression[] => {
    const p = left.get(path);
    if (!p) return [];
    left.delete(path);
    // `loom.page-unlinked` reports a page no typed link can name.
    if (!nameable(ui, p)) return [];
    return [
      builderCall("NavLink", [
        { value: pageLink(p.path) },
        ...(label ? [{ name: "label", value: label }] : []),
        { name: "testid", value: stringLit(testid) },
      ]),
    ];
  };
  const all = projectNodes(ui).toArray();
  // Of two declarations of one name, the pages are of the one the ui's apis serve.
  const served = new Set<AstNode>(apis.flatMap(apiContexts));
  const servedNames = new Set(
    all.flatMap((n) =>
      (isAggregate(n) || isWorkflow(n)) && served.has(n.$container) ? [n.name] : [],
    ),
  );
  const declared = all.filter(
    (n) =>
      !(isAggregate(n) || isWorkflow(n)) || !servedNames.has(n.name) || served.has(n.$container),
  );
  const listed = declared.filter((n): n is Aggregate => isAggregate(n) && !n.isAbstract);
  // An aggregate's other pages, the author's included, are reached from its list.
  for (const a of listed)
    for (const role of ["New", "Detail"]) left.delete(`${plural(a.name)}.${role}`);
  // One section per context: its aggregates' lists, then its workflows.  The
  // index of every workflow sits with them when they are all one context's.
  const sections = new Map<string, Expression[]>();
  const put = (label: string, links: readonly Expression[]): void => {
    if (links.length > 0) sections.set(label, [...(sections.get(label) ?? []), ...links]);
  };
  for (const a of listed)
    put(
      contextHeading(a),
      take(
        `${plural(a.name)}.List`,
        modelTextExpr("plural", [a.name]),
        `nav-${routeSegmentFor(a.name)}`,
      ),
    );
  const flows = declared.filter(
    (n): n is Workflow => isWorkflow(n) && isBoundedContext(n.$container),
  );
  // The declaration a context's heading is written from.
  const headed = new Map([...listed, ...flows].map((n) => [contextHeading(n), n]));
  const headings = new Set(flows.map(contextHeading));
  put(
    headings.size === 1 ? [...headings][0]! : "Workflows",
    take("WorkflowsIndex", stringLit("All workflows"), "nav-workflows"),
  );
  for (const w of flows) {
    const base = w.name.charAt(0).toUpperCase() + w.name.slice(1);
    const slug = `nav-workflow-${snake(w.name)}`;
    put(contextHeading(w), [
      ...take(`${base}Workflow`, modelTextExpr("label", [w.name]), slug),
      ...take(
        `${base}InstancesList`,
        stringLit(`${humanize(w.name)} instances`),
        `${slug}-instances`,
      ),
    ]);
  }
  const own = [...left.values()]
    .filter((p) => !originOf(p.page))
    .flatMap((p) =>
      take(
        p.path.join("."),
        constantPageTitle(p.page) === undefined
          ? stringLit(humanize(p.path[p.path.length - 1]!))
          : undefined,
        `nav-${snake(p.path.map((s) => s.charAt(0).toUpperCase() + s.slice(1)).join(""))}`,
      ),
    );
  put("Pages", own);
  return [...sections].map(([label, links]) =>
    builderCall("NavSection", [
      { value: headed.has(label) ? menuSection(headed.get(label)!) : stringLit(label) },
      ...links.map(child),
    ]),
  );
}

/** A menu link opens a page with a route and no parameters. */
function opens({ page }: SitePage): boolean {
  const route = pageRoute(page);
  return !!route && !route.includes(":") && (page.params ?? []).length === 0;
}

/** Whether a typed link can name the page: the ui gives its name no other
 *  meaning (`resolvePageLink`, `src/language/page-link.ts`). */
function nameable(ui: Ui, { path }: SitePage): boolean {
  const head = path[0]!;
  return path.length === 1
    ? !ui.members.some((m) => (isComponent(m) || isUiFunction(m)) && m.name === head)
    : !ui.members.some((m) => isStore(m) && m.name === head) &&
        !apisInScope(ui).some((a) => a.name === head);
}
