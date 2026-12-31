// Unfold code action: when the cursor sits on `with X(...)`, the
// refactor replaces the macro call with its expanded source.
// Combined with the structural printer's roundtrip guarantees, the
// unfolded source re-parses to identical IR.

import { NodeFileSystem } from "langium/node";
import { describe, expect, it } from "vitest";
import type { CodeAction, Position, TextEdit } from "vscode-languageserver";
import { createDddServices } from "../../src/language/ddd-module.js";
import type { Model } from "../../src/language/generated/ast.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { toLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";
import { validationHelper } from "../_helpers/versioned.js";

const services = createDddServices(NodeFileSystem);
const validate = validationHelper(services.Ddd);

/** Locate the position of the first occurrence of `marker` in
 * `source`, returning an LSP Position (line/character).  Used to
 * point the code-action `range` at a specific macro name. */
function positionOf(source: string, marker: string): Position {
  const offset = source.indexOf(marker);
  if (offset < 0) throw new Error(`marker "${marker}" not found`);
  const before = source.slice(0, offset);
  const lines = before.split("\n");
  return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
}

/** Apply LSP TextEdits to a source string. */
function applyEdits(text: string, edits: TextEdit[]): string {
  // Sort edits descending by start offset so we don't shift earlier
  // ranges when applying later ones.
  const sorted = [...edits].sort((a, b) => {
    if (a.range.start.line !== b.range.start.line) return b.range.start.line - a.range.start.line;
    return b.range.start.character - a.range.start.character;
  });
  let out = text;
  for (const e of sorted) {
    const start = offsetOf(text, e.range.start);
    const end = offsetOf(text, e.range.end);
    out = out.slice(0, start) + e.newText + out.slice(end);
    text = out; // refresh reference for next iteration
  }
  return out;
}

function offsetOf(text: string, pos: Position): number {
  let offset = 0;
  let line = 0;
  for (let i = 0; i < text.length && line < pos.line; i++) {
    if (text[i] === "\n") line++;
    offset = i + 1;
  }
  return offset + pos.character;
}

async function unfold(
  source: string,
  macroNameInSource: string,
  titlePrefix = "Unfold macro",
): Promise<string> {
  const result = await validate(source);
  const document = result.document;
  const pos = positionOf(source, macroNameInSource);
  const actions = (await services.Ddd.lsp.CodeActionProvider!.getCodeActions(document, {
    textDocument: { uri: document.textDocument.uri },
    range: { start: pos, end: pos },
    context: { diagnostics: [] },
  })) as CodeAction[];
  const action = actions.find((a) => a.title.startsWith(titlePrefix));
  if (!action) {
    throw new Error(`no unfold action; got: ${actions.map((a) => a.title).join(", ")}`);
  }
  const edits = action.edit?.changes?.[document.textDocument.uri] ?? [];
  return applyEdits(source, edits);
}

describe("unfold code action", () => {
  // NOTE: `softDeletable`/`auditable`/`tenantOwned` are built-in capabilities
  // (not macros).  A `with <cap>` clause unfolds through the capability path
  // (`Unfold capability '<name>'` — see the dedicated describe below), which
  // splices the capability's member source; `softDelete` (the operations) is
  // still a macro and unfolds as `Unfold macro`.  Clause order is
  // `softDelete, softDeletable` so the marker search lands on the standalone
  // `softDelete` and not the `softDelete` inside `softDeletable`.

  it("offers an `Unfold macro 'softDelete'` refactor that materializes the operations", async () => {
    const source = `
context Sales {
  aggregate Order is softDeletable has softDelete {
    subject: string
  }
}

language Domain { term Order { plural: Orders } }
`;
    const unfolded = await unfold(source, "softDelete");
    // The softDelete macro call is gone; the capability remains:
    expect(unfolded).toMatch(/is softDeletable/);
    expect(unfolded).not.toMatch(/softDelete,/);
    // Operations materialized into the aggregate body:
    expect(unfolded).toMatch(/operation softDelete/);
    expect(unfolded).toMatch(/operation restore/);
  });

  it("writes the capability `softDelete` applied, where the source had none", async () => {
    for (const [is, header] of [
      ["", "aggregate Order is softDeletable {"],
      [
        "is optimisticallyConcurrent ",
        "aggregate Order is optimisticallyConcurrent, softDeletable {",
      ],
    ]) {
      const source = `
context Sales {
  aggregate Order ${is}has softDelete {
    subject: string
  }
}

language Domain { term Order { plural: Orders } }
`;
      const unfolded = await unfold(source, "softDelete");
      expect(unfolded).toContain(header);
      expect((await parseString(unfolded)).errors).toEqual([]);
    }
  });

  it("re-parses to a working program after unfold", async () => {
    const source = `
context Sales {
  aggregate Order is softDeletable has softDelete {
    subject: string
  }
}

language Domain { term Order { plural: Orders } }
`;
    const unfolded = await unfold(source, "softDelete");
    const reparseResult = await validate(unfolded);
    const errors = reparseResult.diagnostics.filter((d) => d.severity === 1);
    expect(errors).toEqual([]);
  });

  it("threads ref-list args through unfold (`pages(of: [SalesApi])`)", async () => {
    const source = `
system Demo {
  subdomain Sales {
    context S has handlers {
      aggregate Order is optimisticallyConcurrent {
        subject: string
      }
    }
  }
  api SalesApi has routes(of: Sales)
  ui Admin has pages(of: [SalesApi]) { }
}

language Domain { term Order { plural: Orders } }
`;
    const result = await unfold(source, "pages");
    expect(result).not.toMatch(/has pages\(/);
    expect(result).toMatch(/page List/);
    expect(result).toMatch(/page New/);
    expect(result).toMatch(/page Detail/);
    // The page bodies are a deeply nested widget-call tree
    // (Stack/Toolbar/QueryView/Table/Column/...): they come out multi-line and
    // indented.
    const listBody = result.slice(result.indexOf("page List"), result.indexOf("page New"));
    expect(listBody.split("\n").length).toBeGreaterThan(5);
    expect(listBody).toMatch(/\n\s+Column \{/);
    for (const line of listBody.split("\n")) expect(line.length).toBeLessThanOrEqual(120);
    // And the source re-parses cleanly:
    const reparse = await validate(result);
    expect(reparse.diagnostics.filter((d) => d.severity === 1)).toEqual([]);
  });

  it("unfolds `has softDelete` one level into capability + child ops macros", async () => {
    // The composer emits a typed `is softDeletable` on the context (which
    // fans the capability — state + filter — to every aggregate) and a child
    // `has softDelete` ops macro on each aggregate.  Unfold is one-level: those
    // calls appear rather than their fully-expanded contributions.
    const source = `
context Sales has softDelete {
  aggregate Order {
    subject: string
  }
  aggregate Customer {
    name: string
  }
}

language Domain { term Order { plural: Orders } term Customer { plural: Customers } }
`;
    const unfolded = await unfold(source, "softDelete");
    expect(unfolded).not.toMatch(/context Sales[^{]*has softDelete/);
    // Typed capability application on the context:
    expect(unfolded).toMatch(/is softDeletable/);
    // Child ops macro on each aggregate:
    expect(unfolded).toMatch(/aggregate Order has softDelete \{/);
    expect(unfolded).toMatch(/aggregate Customer has softDelete \{/);
    // NOT flattened — child contributions stay opaque at this level:
    expect(unfolded).not.toMatch(/operation softDelete/);
    expect(unfolded).not.toMatch(/isDeleted: bool/);
    // Re-parses cleanly (running the capability + macros gives the same IR):
    const reparse = await validate(unfolded);
    expect(reparse.diagnostics.filter((d) => d.severity === 1)).toEqual([]);
  });

  it("unfold one level can be applied recursively to reach raw source", async () => {
    // softDelete → `is softDeletable` (context) + `with
    // softDelete` (each aggregate); then unfold the aggregate's `softDelete` →
    // the operations materialize as source.
    const source = `
context Sales has softDelete {
  aggregate Order {
    subject: string
  }
}

language Domain { term Order { plural: Orders } }
`;
    let result = await unfold(source, "softDelete");
    expect(result).toMatch(/aggregate Order has softDelete/);
    result = await unfold(result, "softDelete");
    // After the second unfold, the operations materialize on the aggregate:
    expect(result).toMatch(/operation softDelete/);
    expect(result).toMatch(/operation restore/);
    // The capability application stays at the context:
    expect(result).toMatch(/is softDeletable/);
  });

  it("unfolds `is tenantOwned` into the tenant field + stamp + filter source", async () => {
    // Capability unfold (the anti-magic story): `is tenantOwned`
    // materializes exactly what it attaches.
    const source = `
system D {
  roles { manager }
  user { id: guid  tenantId: Org id }
  subdomain M {
    tenancy using Org
    context Sales {
      aggregate Invoice is tenantOwned, optimisticallyConcurrent {
        number: string
      }
      aggregate Org is optimisticallyConcurrent { name: string }
    }
  }
}

language Domain { term Invoice { plural: Invoices } term Org { plural: Orgs } }
`;
    const unfolded = await unfold(source, "tenantOwned", "Unfold capability");
    // The clause is gone; the members materialized as source:
    expect(unfolded).not.toMatch(/is tenantOwned/);
    expect(unfolded).toMatch(/internal tenant: Org id unchecked/);
    expect(unfolded).toMatch(/stamp onCreate \{/);
    expect(unfolded).toMatch(/tenant := currentTenant/);
    // Absence: rows carry `tenant` only.
    expect(unfolded).not.toMatch(/dataKey/);
    expect(unfolded).toMatch(/filter this\.tenant == currentTenant/);
    // And the unfolded source re-parses cleanly:
    const reparse = await validate(unfolded);
    expect(reparse.diagnostics.filter((d) => d.severity === 1)).toEqual([]);
  });

  it("unfolds a capability carrying save-time preconditions into re-parsing source", async () => {
    const source = `
capability optimisticallyConcurrent {
  token lockVersion: int = 1
  stamp onUpdate { lockVersion := lockVersion + 1 }
  precondition onUpdate persisted.lockVersion == lockVersion else ConcurrencyConflict
  precondition onDelete persisted.lockVersion == lockVersion
}
context Sales {
  aggregate Order is optimisticallyConcurrent {
    subject: string
  }
}
`;
    const unfolded = await unfold(
      source,
      "optimisticallyConcurrent {\n    subject",
      "Unfold capability",
    );
    expect(unfolded).not.toMatch(/with optimisticallyConcurrent/);
    expect(unfolded).toMatch(
      /precondition onUpdate persisted\.lockVersion == lockVersion else ConcurrencyConflict/,
    );
    expect(unfolded).toMatch(/precondition onDelete persisted\.lockVersion == lockVersion\n/);
    const reparse = await validate(unfolded);
    expect(reparse.diagnostics.filter((d) => d.severity === 1)).toEqual([]);
  });

  it("unfolds `is softDeletable` (capability path) and keeps sibling macro calls", async () => {
    const source = `
context Sales {
  aggregate Order is softDeletable has softDelete {
    subject: string
  }
}

language Domain { term Order { plural: Orders } }
`;
    const unfolded = await unfold(source, "softDeletable", "Unfold capability");
    expect(unfolded).toMatch(/has softDelete \{/);
    expect(unfolded).not.toMatch(/softDeletable/);
    expect(unfolded).toMatch(/internal isDeleted: bool/);
    expect(unfolded).toMatch(/filter not this\.isDeleted/);
    const reparse = await validate(unfolded);
    expect(reparse.diagnostics.filter((d) => d.severity === 1)).toEqual([]);
  });

  it("refuses to unfold a capability that an `ignoring` clause names (the tag would be lost)", async () => {
    const source = `
context Sales {
  aggregate Order is softDeletable {
    subject: string
  }
  criterion OrdersBySubject(s: string) of Order = this.subject == s
  workflow Sweep {
    create(s: string) {
      let xs = Order.all(OrdersBySubject(s)) ignoring softDeletable
      for o in xs { }
    }
  }
}

language Domain { term Order { plural: Orders } term Sweep { plural: Sweeps } }
`;
    await expect(unfold(source, "softDeletable", "Unfold capability")).rejects.toThrow(
      /no unfold action/,
    );
    // The same capability with no `ignoring` reference still unfolds.
    const plain = source.replace(" ignoring softDeletable", "");
    await expect(unfold(plain, "softDeletable", "Unfold capability")).resolves.toMatch(
      /filter not this\.isDeleted/,
    );
  });

  it("a user-declared capability wins over the built-in in capability unfold", async () => {
    // The declaration sits AFTER the usage so the marker search lands on the
    // `with` clause's MacroCall (positionOf finds the first occurrence).
    const source = `
context Sales {
  aggregate Order is tenantOwned {
    subject: string
  }
}
capability tenantOwned { archived: bool }

language Domain { term Order { plural: Orders } }
`;
    const unfolded = await unfold(source, "tenantOwned", "Unfold capability");
    expect(unfolded).toMatch(/archived: bool/);
    expect(unfolded).not.toMatch(/tenantId/);
  });

  it("unfolds `pagedHandler(of: <retrieval>, requires: <Policy>)` into the gated handler", async () => {
    const source = `
context Sales has pagedHandler(of: TopInRegion, requires: Staff) {
  aggregate Order { region: string  rank: int }
  policy Staff(): bool = true
  criterion InRegion(rgn: string) of Order = region == rgn
  retrieval TopInRegion(rgn: string) of Order { where InRegion(rgn)  sort: [rank desc] }
}

language Domain { term Order { plural: Orders } }
`;
    const unfolded = await unfold(source, "pagedHandler");
    expect(unfolded).not.toContain("pagedHandler");
    expect(unfolded).toMatch(
      /queryHandler ListOrderByTopInRegion\(query: ListOrderByTopInRegion\): Order paged requires Staff\(\) \{\s*let result = Order\.all\(TopInRegion\(query\.rgn\)\)\s*return result\s*\}/,
    );
    const reparse = await validate(unfolded);
    expect(reparse.diagnostics.filter((d) => d.severity === 1)).toEqual([]);
  });

  it("unfolds `getHandler(of: <criterion>, requires: <Policy>)` into the guarded single-row handler", async () => {
    const source = `
context Shop has getHandler(of: ByCode, requires: Staff) {
  aggregate Order { code: string }
  policy Staff(): bool = true
  criterion ByCode(code: string) of Order = this.code == code
}

language Domain { term Order { plural: Orders } }
`;
    const unfolded = await unfold(source, "getHandler");
    expect(unfolded).not.toContain("getHandler");
    expect(unfolded).toMatch(
      /query GetOrderByCode \{\s*code: string\s*\}\s*queryHandler GetOrderByCode\(query: GetOrderByCode\): Order requires Staff\(\) \{\s*if let order = Order\.find\(ByCode\(query\.code\)\) \{\s*return order\s*\} else \{\s*notFound "not_found"\s*\}\s*\}/,
    );
    const reparse = await validate(unfolded);
    expect(reparse.diagnostics.filter((d) => d.severity === 1)).toEqual([]);
  });

  it("unfolds `getHandler(of: <Aggregate>, key: …)` into a `getBy` read", async () => {
    const source = `
context Shop has getHandler(of: Item, key: "sku") {
  aggregate Item {
    sku: string
    unique (sku)
  }
}

language Domain { term Item { plural: Items } }
`;
    const unfolded = await unfold(source, "getHandler");
    expect(unfolded).not.toContain("getHandler");
    expect(unfolded).toMatch(
      /query GetItemBySku \{\s*sku: string\s*\}\s*queryHandler GetItemBySku\(query: GetItemBySku\): Item \{\s*let item = Item\.getBy\(sku: query\.sku\)\s*return item\s*\}/,
    );
    const reparse = await validate(unfolded);
    expect(reparse.diagnostics.filter((d) => d.severity === 1)).toEqual([]);
  });

  it("unfolds `has sharing` into the share surface and writes `is shareable`", async () => {
    const source = `
system S {
  roles { manager }
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context C {
      aggregate Org is optimisticallyConcurrent, has crud { name: string }
      aggregate Doc is tenantOwned, optimisticallyConcurrent has sharing, crud {
        title: string
      }
      policy { allow share on Doc when currentUser.role == manager }
    }
  }
}
language Domain { term Org { plural: Orgs } term Doc { plural: Docs } }
`;
    // A fresh workspace: an earlier case in this file declares its own
    // `capability tenantOwned`, which a shared workspace would resolve here.
    const fresh = createDddServices(NodeFileSystem);
    const freshValidate = validationHelper(fresh.Ddd);
    const first = await freshValidate(source);
    const pos0 = positionOf(source, "sharing, crud");
    const acts = (await fresh.Ddd.lsp.CodeActionProvider!.getCodeActions(first.document, {
      textDocument: { uri: first.document.textDocument.uri },
      range: { start: pos0, end: pos0 },
      context: { diagnostics: [] },
    })) as CodeAction[];
    const act = acts.find((a) => a.title.startsWith("Unfold macro"))!;
    const out = applyEdits(source, act.edit?.changes?.[first.document.textDocument.uri] ?? []);
    for (const line of [
      "aggregate DocShare is tenantOwned {",
      "operation revoke()",
      "event DocShared",
      "event DocUnshared",
      "policy DocGranteeIsMe(s: DocShare): bool =",
      "policy DocSharedWithMe(x: Doc): bool = exists DocShare as s where",
      "allow read on DocShare as s where DocGranteeIsMe(s)",
      "allow write on Doc as x where",
      "aggregate Doc is tenantOwned, optimisticallyConcurrent, shareable has crud {",
    ])
      expect(out).toContain(line);
    // A plain share names one person: no grantee kind, no tenant (D4).
    expect(out).not.toContain("granteeKind");
    expect(out).not.toContain("enum ShareGranteeKind");
    // The ejected source is ordinary Loom: it validates clean, and the share
    // gate still finds its aggregate.
    const again = await freshValidate(out);
    const errors = again.diagnostics.filter((d) => d.severity === 1);
    expect(errors.map((d) => d.message)).toEqual([]);
    const loom = toLoomModel(again.document.parseResult.value as Model);
    const share = loom.systems[0]!.subdomains[0]!.contexts[0]!.aggregates.find(
      (a) => a.name === "DocShare",
    )!;
    expect(share.creates[0]!.statements[0]).toMatchObject({ source: "allow share on Doc" });
  });

  it("does not offer unfold when cursor isn't on a macro call", async () => {
    const source = `
context Sales {
  aggregate Order {
    subject: string
  }
}

language Domain { term Order { plural: Orders } }
`;
    const result = await validate(source);
    const document = result.document;
    const pos = positionOf(source, "subject");
    const actions = (await services.Ddd.lsp.CodeActionProvider!.getCodeActions(document, {
      textDocument: { uri: document.textDocument.uri },
      range: { start: pos, end: pos },
      context: { diagnostics: [] },
    })) as CodeAction[];
    expect(actions.find((a) => a.title.startsWith("Unfold macro"))).toBeUndefined();
  });
});

describe("unfolding a macro that writes operations", () => {
  const system = (aggregate: string) => `
system S {
  subdomain Sales {
    context Ordering has handlers {
      ${aggregate}
    }
  }
  api A has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: Ordering, kind: state, use: pg }
  deployable d { platform: node  contexts: [Ordering]  resources: [st]  serves: A  port: 3000 }
}
`;

  /** `METHOD path operationId` of every operation the deployable serves. */
  async function routes(source: string): Promise<string[]> {
    const files = await generateSystemFiles(source);
    const contract = [...files].find(([path]) => path.endsWith("d.openapi.json"))![1];
    const paths = JSON.parse(contract).paths as Record<
      string,
      Record<string, { operationId: string }>
    >;
    return Object.entries(paths)
      .flatMap(([path, ops]) =>
        Object.entries(ops).map(([method, op]) => `${method} ${path} ${op.operationId}`),
      )
      .sort();
  }

  // An unfold is a refactor: the public names it leaves are the ones it found.
  it("keeps every route and operationId", async () => {
    const source = system("aggregate Order is softDeletable has softDelete, crud { code: string }");
    const unfolded = await unfold(source, "softDelete, crud");
    expect(unfolded).toContain("operation softDelete");
    const before = await routes(source);
    expect(before.join("\n")).toContain("softDeleteOrder");
    expect(await routes(unfolded)).toEqual(before);
  });

  // What the author declares replaces what the macro would write, so the
  // unfolded text carries the author's member alone.
  it("leaves out what the aggregate declares itself", async () => {
    for (const [authored, once] of [
      ["create(name: string) { lines += Line { qty: 1 } }", /\bcreate\(/g],
      ["destroy { }", /\bdestroy\b/g],
      ["operation update(name: string) { name := name }", /\boperation update\(/g],
    ] as const) {
      const source = system(
        `aggregate Rel is optimisticallyConcurrent has crud {
        name: string
        contains lines: Line[]
        ${authored}
        entity Line { qty: int }
      }`,
      );
      const before = await routes(source);
      const unfolded = await unfold(source, "crud");
      expect(unfolded).not.toContain("has crud");
      expect(unfolded).toContain(authored);
      expect(unfolded.match(once), authored).toHaveLength(1);
      const { diagnostics } = await validate(unfolded);
      expect(diagnostics.filter((d) => d.severity === 1)).toEqual([]);
      expect(await routes(unfolded)).toEqual(before);
    }
  });

  it("writes a page the author replaced once, and the others into the author's area", async () => {
    const source = `${system(
      "aggregate Order is optimisticallyConcurrent has crud { code: string }",
    ).replace(
      "api A has",
      `ui Web has pages(of: [A]) {
    area Orders {
      page List { route: "/orders" title: "Mine" body: Text { "mine" } }
    }
  }
  api A has`,
    )}
language Domain { term Order { plural: Orders } }
`;
    const unfolded = await unfold(source, "pages(of");
    expect(unfolded.match(/\barea Orders\b/g)).toHaveLength(1);
    expect(unfolded.match(/\bpage List\b/g)).toHaveLength(1);
    expect(unfolded).toMatch(/\bpage Detail\b/);
    const { diagnostics } = await validate(unfolded);
    expect(diagnostics.filter((d) => d.severity === 1)).toEqual([]);
  });

  const app = (context: string) => `${system(context).replace(
    "  deployable d {",
    `  user { id: string }
  ui Web has pages(of: [A]), home { }
  deployable web { platform: web targets: d ui: Web { A: d } design: shadcn port: 3001 }
  deployable d {`,
  )}
language Domain { term Order { plural: Orders } }
`;

  // `routes(of:)` and the pages ask whether the context has the handler, not who
  // wrote it: the History section, the instance pages and a multi-word operation's
  // short name (`AddLine`) stay.
  it("generates the same tree when `has handlers` is written out", async () => {
    const source = app(`aggregate Order is changeAudited has crud {
        code: string
        note: string?
        operation addNote(text: string) when note == null { note := text }
      }
      workflow Follow {
        order: Order id
        create(order: Order id) { }
      }`);
    const before = await generateSystemFiles(source);
    expect([...before.keys()].filter((f) => /follow.*\.tsx$/.test(f)).length).toBeGreaterThan(1);
    const unfolded = await unfold(source, "handlers {");
    expect(unfolded).toContain("command AddNote {");
    expect(await generateSystemFiles(unfolded)).toEqual(before);
  });

  // `AuditEntry id` names the built-in aggregate; the bare keyword is the history
  // record, so the list of the aggregate's rows answers its response record.
  it("writes the reads of the audit store as source that parses", async () => {
    const source = app(`policy { read AuditEntry requires true }
      aggregate Order is changeAudited has crud { code: string }`);
    const unfolded = await unfold(source, "handlers {");
    expect(unfolded).toContain("id: AuditEntry id");
    expect(unfolded).toContain("): AuditEntryResponse paged {");
    expect(await generateSystemFiles(unfolded)).toEqual(await generateSystemFiles(source));
  });
});
