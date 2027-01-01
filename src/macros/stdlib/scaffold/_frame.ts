// The frame a `pages(…)` writes around its pages, as visible
// source (`unfold` ejects it):
//
//   component SessionMenu() { action leave() { signOut() }  body: Button { … } }
//   frame: Frame {
//     banner: { start: Anchor { "Shop", to: Home() },
//               end: Group { OrgSwitch { … }, LocaleSwitcher {}, SessionMenu {} } },
//     nav: Nav { menu(), testid: "nav-sidebar" }
//   }
//
// An author's own `frame:`
// stands, and nothing is written.
//
// The page macro `menu()` (`src/macros/page-macros.ts`) writes the menu over the
// finished pages of the ui: a section per context (its aggregates' lists and
// workflows), then every other page that a link can open.  Its links
// carry the generated shell's test ids, so an end-to-end suite finds the same
// menu.  A link's gate is its page's own `requires` (`src/ir/plan/nav-link-gate.ts`),
// so none is spelled here.

import { type AstNode, AstUtils } from "langium";
import { apiContexts } from "../../../language/api-subdomain.js";
import { projectDeclarations } from "../../../language/composed-roots.js";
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
  isNameRef,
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
import { apisInScope, apisOfUi } from "../../../language/ui-apis.js";
import { uiHosts } from "../../../language/ui-hosts.js";
import { humanize, plural, snake, upperFirst } from "../../../util/naming.js";
import { camelId, opHandler } from "../../../util/openapi-ids.js";
import { MEMBERSHIP_FEED_HANDLER } from "../../../util/principal.js";
import { routeSegmentFor } from "../../../util/storage-names.js";
import type { Expression, MacroFacts, Ui } from "../../api/index.js";
import {
  binaryExpr,
  builderCall,
  callExpr,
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
  const links = menuOver(ui, pages).linked.size > 0;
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
      ...(links
        ? [
            {
              name: "nav",
              value: builderCall("Nav", [
                child(callExpr("menu", [])),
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
  const system = projectDeclarations(ui).find(isSystem);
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
      ? projectDeclarations(ui).find(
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

/** A section of the menu: its heading, and a link per page by the page's dotted path. */
interface MenuSection {
  readonly heading: () => Expression;
  readonly links: readonly { readonly path: string; readonly link: () => Expression }[];
}

/** What `menu()` can say of the pages of `ui`: the links it writes, and every page
 *  there is. */
export interface SiteMenu {
  readonly linked: ReadonlySet<string>;
  readonly pages: ReadonlySet<string>;
  /** A `NavSection` per context and one for the other pages, without the pages
   *  `except` names and without a section they leave empty. */
  write(except: ReadonlySet<string>): Expression[];
}

/** The menu over the finished pages of `ui`. */
export const siteMenu = (ui: Ui): SiteMenu => menuOver(ui, sitePages([ui.members]));

function menuOver(ui: Ui, pages: readonly SitePage[]): SiteMenu {
  const sections = menuSections(ui, pages);
  return {
    linked: new Set(sections.flatMap((s) => s.links.map((l) => l.path))),
    pages: new Set(pages.map((p) => p.path.join("."))),
    write: (except) =>
      sections.flatMap(({ heading, links }) => {
        const kept = links.filter((l) => !except.has(l.path));
        return kept.length > 0
          ? [builderCall("NavSection", [{ value: heading() }, ...kept.map((l) => child(l.link()))])]
          : [];
      }),
  };
}

/** The contexts behind `page`: those of the apis it reads, else of the apis its ui
 *  names. */
function contextsBehind(ui: Ui, page: Page | undefined): ReadonlySet<AstNode> {
  const named = new Set(
    page
      ? AstUtils.streamAllContents(page)
          .filter(isNameRef)
          .map((r) => r.name)
      : [],
  );
  const read = apisInScope(ui).filter((a) => named.has(a.name));
  return new Set((read.length > 0 ? read : apisOfUi(ui)).flatMap(apiContexts));
}

function menuSections(ui: Ui, pages: readonly SitePage[]): MenuSection[] {
  const left = new Map(
    pages.filter((p) => opens(p) && pageRoute(p.page) !== "/").map((p) => [p.path.join("."), p]),
  );
  type Link = MenuSection["links"][number];
  const take = (path: string, label: (() => Expression) | undefined, testid: string): Link[] => {
    const p = left.get(path);
    if (!p) return [];
    left.delete(path);
    // `loom.page-unlinked` reports a page no typed link can name.
    if (!nameable(ui, p)) return [];
    const link = (): Expression =>
      builderCall("NavLink", [
        { value: pageLink(p.path) },
        ...(label ? [{ name: "label", value: label() }] : []),
        { name: "testid", value: stringLit(testid) },
      ]);
    return [{ path, link }];
  };
  const all = projectDeclarations(ui);
  // Of two declarations of one name, the pages are of the one they read.
  const shown = <T extends Aggregate | Workflow>(
    declared: readonly T[],
    pagesOf: (d: T) => readonly string[],
  ): T[] =>
    declared.filter((d) => {
      const namesakes = declared.filter((o) => o.name === d.name);
      if (namesakes.length === 1) return true;
      const page = pagesOf(d).flatMap((path) => left.get(path) ?? [])[0]?.page;
      const behind = contextsBehind(ui, page);
      return behind.has(d.$container) || !namesakes.some((o) => behind.has(o.$container));
    });
  const listPage = (a: Aggregate): string => `${plural(a.name)}.List`;
  const flowPages = (w: Workflow): [start: string, instances: string] => {
    const base = upperFirst(w.name);
    return [`${base}Workflow`, `${base}InstancesList`];
  };
  const listed = shown(
    all.filter((n): n is Aggregate => isAggregate(n) && !n.isAbstract),
    (a) => [listPage(a)],
  );
  const flows = shown(
    all.filter((n): n is Workflow => isWorkflow(n) && isBoundedContext(n.$container)),
    flowPages,
  );
  // An aggregate's other pages, the author's included, are reached from its list.
  for (const a of listed)
    for (const role of ["New", "Detail"]) left.delete(`${plural(a.name)}.${role}`);
  // One section per context: its aggregates' lists, then its workflows.  The
  // index of every workflow sits with them when they are all one context's.
  const sections = new Map<string, Link[]>();
  const put = (label: string, links: readonly Link[]): void => {
    if (links.length > 0) sections.set(label, [...(sections.get(label) ?? []), ...links]);
  };
  for (const a of listed)
    put(
      contextHeading(a),
      take(listPage(a), () => modelTextExpr("plural", [a.name]), `nav-${routeSegmentFor(a.name)}`),
    );
  // The declaration a context's heading is written from.
  const headed = new Map([...listed, ...flows].map((n) => [contextHeading(n), n]));
  const headings = new Set(flows.map(contextHeading));
  put(
    headings.size === 1 ? [...headings][0]! : "Workflows",
    take("WorkflowsIndex", () => stringLit("All workflows"), "nav-workflows"),
  );
  for (const w of flows) {
    const [start, instances] = flowPages(w);
    const slug = `nav-workflow-${snake(w.name)}`;
    put(contextHeading(w), [
      ...take(start, () => modelTextExpr("label", [w.name]), slug),
      ...take(instances, () => stringLit(`${humanize(w.name)} instances`), `${slug}-instances`),
    ]);
  }
  for (const p of [...left.values()])
    put(
      "Pages",
      take(
        p.path.join("."),
        constantPageTitle(p.page) === undefined
          ? () => stringLit(humanize(p.path[p.path.length - 1]!))
          : undefined,
        `nav-${snake(p.path.map(upperFirst).join(""))}`,
      ),
    );
  return [...sections].map(([label, links]) => ({
    heading: () => {
      const of = headed.get(label);
      return of ? menuSection(of) : stringLit(label);
    },
    links,
  }));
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
