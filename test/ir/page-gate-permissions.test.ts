// A page `requires` gate may name a permission — the catalogue has to reach it.
//
// `docs/auth.md` documents both halves: a `page { requires <expr> }` gate is
// evaluated client-side against the verified session claims, and
// `permissions.<name>` "lowers to a plain string literal … the runtime is
// `string[].includes(string)` either side of the wire".  Put them together and
// `requires currentUser.permissions.contains(permissions.read)` is the
// documented spelling of a gated page.
//
// It threw.  `permissions { … }` is a SUBDOMAIN member while a `ui` is a SYSTEM
// member, and `lowerUi` took no permissions catalogue — so the rewrite in
// `resolveNameRef` never fired, `permissions` stayed `refKind: "unknown"`, and
// `renderGateExpr` (which is deliberately closed to currentUser + constants)
// threw a raw Node stack trace out of `ddd generate system` on a model that had
// just validated `0 error(s), 0 warning(s)` (F-011).
//
// A ui is not scoped to one subdomain, so the catalogue threaded in is the
// system-wide union with ambiguous bare names DROPPED — two subdomains each
// declaring `read` give different runtime strings (`sales.read` /
// `billing.read`), and silently gating a page on whichever lowered first would
// be worse than not resolving it.
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { parseString } from "../_helpers/parse.js";

/** Phase ⑦ diagnostics for a source — `generateSystemFiles` never runs the IR
 *  validator (only the CLI and `src/api` do), so a check that lives there is
 *  invisible to a generate-only assertion. */
async function irErrors(source: string) {
  const { model } = await parseString(source, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model))).filter(
    (d) => d.severity === "error",
  );
}

const sys = (subdomains: string) =>
  bindUiApis(`
system X {
  user { id: string  permissions: string[] }
  auth { enforcement: opt, oidc { issuer: env("I") clientId: env("C") } }
${subdomains}
  ui Web {
    framework: react
    page Secret {
      route: "/secret"
      requires currentUser.permissions.contains(permissions.read)
      body: Heading { "Top secret" }
    }
  }
  storage p { type: postgres }
  resource r { for: C, kind: state, use: p }
  deployable api { platform: node, contexts: [C], dataSources: [r], auth: required, port: 3000, serves: none }
  deployable web { platform: web design: mantine, targets: api, ui: Web, auth: ui, port: 3001 }
}
`);

const ONE_SUBDOMAIN = sys(`  subdomain S {
    permissions { read }
    context C has handlers {
      aggregate Thing is optimisticallyConcurrent, has crud { name: string  derived display: string = name }
    }
  }`);

/** Two subdomains both declaring `read`.  The bare name is genuinely ambiguous
 *  from a ui, so it must NOT resolve to either one. */
const AMBIGUOUS = sys(`  subdomain S {
    permissions { read }
    context C has handlers {
      aggregate Thing is optimisticallyConcurrent, has crud { name: string  derived display: string = name }
    }
  }
  subdomain T {
    permissions { read }
    context D {
      aggregate Other is optimisticallyConcurrent, has crud { tag: string  derived display: string = tag }
    }
  }`);

describe("a page `requires` gate resolves `permissions.<name>`", () => {
  it("emits the runtime string the backend uses, not a crash", async () => {
    const files = await generateSystemFiles(ONE_SUBDOMAIN);
    const page = [...files].find(([p]) => p.endsWith("pages/secret.tsx"))?.[1];
    expect(page, "secret page not emitted").toBeDefined();
    // `s.read` is `<subdomain>.<name>` lowercased — the same `runtimeString`
    // the backend gate compares against, which is the point: one wire value on
    // both sides.
    expect(page!).toContain('currentUser.permissions.includes("s.read")');
  });

  it("an ambiguous bare name is REPORTED, not silently bound", async () => {
    // Both subdomains declare `read`, so `permissions.read` from a ui names no
    // single runtime string.  Binding the gate to whichever lowered first would
    // gate the page on an arbitrary subdomain's permission; leaving it at the
    // lowering sentinel renders a literal no principal can hold, which
    // permanently forbids the page with nothing said about it.  Both are silent
    // authorization outcomes, so the honest one is a diagnostic.
    const diags = await irErrors(AMBIGUOUS);
    expect(diags.map((d) => d.code)).toContain("loom.unknown-permission");
    const d = diags.find((x) => x.code === "loom.unknown-permission")!;
    expect(d.source).toContain("Web/Secret");
    expect(d.message).toMatch(/ambiguous/);
  });

  it("a MISSPELLED permission is reported by the same check", async () => {
    const typo = ONE_SUBDOMAIN.replace("permissions.read", "permissions.raed");
    const diags = await irErrors(typo);
    expect(diags.map((d) => d.code)).toContain("loom.unknown-permission");
  });
});

// ---------------------------------------------------------------------------
// Every position that can name a permission.  An unresolved name is a string no
// principal holds, so a position the check does not reach is a gate that always
// refuses, with nothing said.
// ---------------------------------------------------------------------------

const TYPO = "currentUser.permissions.contains(permissions.nope)";

const inContext = (member: string, ui = "") =>
  bindUiApis(`
system M {
  user { id: guid  role: string  permissions: string[] }
  subdomain D {
    permissions { edit }
    context C has handlers {
      aggregate Item has crud { name: string }
      event Made { item: Item id }
      command Cmd { n: int }
      query Q { n: int }
      ${member}
    }
  }
  api A { with routes(of: D) }
  ${ui}
}`);

const inAggregate = (member: string) =>
  inContext("").replace("name: string }", `name: string  ${member} }`);

const inUi = (member: string) => inContext("", `ui U { ${member} }`);

const HOME = 'page Home { route: "/" body: Stack { } }';

const POSITIONS: Record<string, string> = {
  "operation gate": inAggregate(`operation o() requires ${TYPO} { name := "a" }`),
  "operation `when`": inAggregate(`operation o() when ${TYPO} { name := "a" }`),
  "operation parameter default": inAggregate(`operation o(b: bool = ${TYPO}) { name := "a" }`),
  "field default": inAggregate(`flag: bool = ${TYPO}`),
  "field mask": inAggregate(`secret: string mask unless ${TYPO}`),
  stamp: inAggregate(`f: bool  stamp onCreate { f := ${TYPO} }`),
  filter: inAggregate(`filter ${TYPO}`),
  observer: inAggregate(`observe onCreate when ${TYPO} { let a = 1 }`),
  criterion: inContext(`criterion K of Item = ${TYPO}`),
  "domain service": inContext(`domainService S { operation o(): bool { return ${TYPO} } }`),
  "command handler gate": inContext(`commandHandler H(c: Cmd) requires ${TYPO} { }`),
  "command handler body": inContext(`commandHandler H(c: Cmd) requires true { let a = ${TYPO} }`),
  "query handler answer": inContext(`queryHandler H(q: Q): bool requires true { return ${TYPO} }`),
  "workflow `on` body": inContext(
    `workflow W { key: Item id  create(m: Made) by m.item { } on(m: Made) by m.item { let a = ${TYPO} } }`,
  ),
  "workflow function": inContext(
    `workflow W { key: Item id  function f(): bool = ${TYPO}  create(m: Made) by m.item { } }`,
  ),
  "workflow read gate": inContext(
    `workflow W requires ${TYPO} { key: Item id  create(m: Made) by m.item { } }`,
  ),
  "projection gate": inContext(
    `projection P requires ${TYPO} { n: int from Item select n = count() }`,
  ),
  "projection fold": inContext(
    `projection P keyed by item { item: Item id  n: int  on(m: Made) { let a = ${TYPO} } }`,
  ),
  "policy gate": inContext(`policy { read Item requires ${TYPO} }`),
  seed: inContext(`seed { Item { name: ${TYPO} ? "a" : "b" } }`),
  "page state": inUi(`page Home { route: "/" state { s: bool = ${TYPO} } body: Stack { } }`),
  "component body": inUi(`component K() { body: Stack { Text { permissions.nope } } } ${HOME}`),
  "store state": inUi(`store St { state { s: bool = ${TYPO} } } ${HOME}`),
  frame: inUi(`frame: Frame { banner: Text { permissions.nope } } ${HOME}`),
};

async function unknownPermissions(source: string) {
  return (await irErrors(source)).filter((d) => d.code === "loom.unknown-permission");
}

describe("an undeclared `permissions.<name>` is reported in every position", () => {
  it.each(Object.entries(POSITIONS))("%s, once", async (_position, source) => {
    expect(await unknownPermissions(source)).toHaveLength(1);
  });

  it("two written occurrences are two reports", async () => {
    const two = inAggregate(`operation o() { let a = ${TYPO}  let b = ${TYPO} }`);
    expect(await unknownPermissions(two)).toHaveLength(2);
  });

  it.each(Object.entries(POSITIONS))("%s: a declared name is accepted", async (_p, source) => {
    expect(
      await unknownPermissions(source.replaceAll("permissions.nope", "permissions.edit")),
    ).toEqual([]);
  });
});
