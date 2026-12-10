// G3 — `this.` on the left of `:=`.
//
// `docs/language.md` has always described `:=` as "assignment to a property
// reachable from `this`", but `this` was not admissible in the `LValue` head,
// so the natural factory and the natural setter were unwritable:
//
//   operation rename(name: string) { this.name := name }   // parse error
//   operation rename(newName: string) { name := newName }  // the only spelling
//
// Every setter parameter therefore had to be renamed away from the field it
// fills.  `LValue` now takes an optional `(thisRef?='this' '.')?` prefix.
//
// The prefix is NOT cosmetic.  It changes how the head resolves, in two places
// that both used to consult locals first:
//
//   - `pathType` (phase ⑤) — the assignment's TARGET TYPE, which is what drives
//     contextual literal elaboration (a bare `0.50` lowers as money only when
//     the target is money-typed).  Under a shadowing parameter the un-prefixed
//     spelling picks up the PARAMETER's type instead of the field's.
//   - `lvalueType` (phase ④) — the AST type-check, for the same reason.
//
// And `lowerStatement`'s lvalue dispatch gains an early `thisRef` branch that
// is the ONLY arm a this-rooted lvalue can reach: the arms below it resolve the
// head as a FREE name (sibling action / store action / domain service / ambient
// resource verb), and `this.` is exactly the spelling that says it is not free.

import { beforeAll, describe, expect, it } from "vitest";
import { isAggregate } from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/index.js";
import { dotnetFile } from "../_helpers/dotnet-layout.js";
import {
  generateSystemFilesOnBackendsPyRoles as generateSystemFilesOnBackends,
  parseString,
} from "../_helpers/index.js";
import { javaFile } from "../_helpers/java-layout.js";

/** The whole point: the parameter and the field share a name. */
const SHADOWED = `
system Shop {
  subdomain Sales {
    context Catalog {
      aggregate Product {
        name: string
        total: money
        operation rename(name: string) {
          this.name := name
        }
        operation adjust(total: decimal) {
          this.total := 0.50
        }
      }
      repository Products for Product { }
    }
  }
  api ShopApi from Sales
  storage db { type: postgres }
  resource catalogState { for: Catalog, kind: state, use: db }
  deployable honoApi   { platform: node   contexts: [Catalog] dataSources: [catalogState] serves: ShopApi port: 3000 }
}
`;

/** The same model spelled the only way that worked before this change. */
const RENAMED = SHADOWED.replace("rename(name: string)", "rename(newName: string)").replace(
  "this.name := name",
  "name := newName",
);

/** ... and the same model with the `this.` dropped, parameter shadow intact. */
const UNPREFIXED = SHADOWED.replace("this.name := name", "name := name").replace(
  "this.total := 0.50",
  "total := 0.50",
);

/** A spelling of the model, its one backend generated on each platform. */
const onEveryBackend = (source: string): Promise<Map<string, string>> =>
  generateSystemFilesOnBackends(source, "honoApi", {
    node: "honoApi",
    dotnet: "dotnetApi",
    java: "javaApi",
    python: "pyApi",
  });

function fileAt(files: Map<string, string>, path: string): string {
  const v = javaFile(files, path) ?? dotnetFile(files, path);
  if (v === undefined) throw new Error(`no emitted file at ${path}`);
  return v;
}

/** The per-backend aggregate class, where an operation body lands. */
const PRODUCT = {
  node: "hono_api/catalog/product.ts",
  dotnet: "dotnet_api/Domain/Products/Product.cs",
  java: "java_api/src/main/java/com/loom/javaapi/features/products/Product.java",
  python: "py_api/app/domain/product.py",
} as const;

/** The money elaboration a money-typed assignment target produces on node. */
const MONEY_LITERAL = 'new Decimal("0.50")';

/** Everything after the operation's signature, up to the next blank-line gap. */
function bodyOf(src: string, marker: string): string {
  const at = src.indexOf(marker);
  if (at < 0) throw new Error(`no '${marker}' in:\n${src}`);
  return src.slice(at, src.indexOf("\n\n", at));
}

describe("G3 — `this.` on the left of `:=`", () => {
  let shadowed: Map<string, string>;
  let renamed: Map<string, string>;
  let unprefixed: Map<string, string>;

  beforeAll(async () => {
    [shadowed, renamed, unprefixed] = await Promise.all([
      onEveryBackend(SHADOWED),
      onEveryBackend(RENAMED),
      onEveryBackend(UNPREFIXED),
    ]);
  }, 120_000);

  it("parses, where it used to be `Expecting token of type '}' but found `this``", async () => {
    const { errors } = await parseString(SHADOWED, { validate: true });
    expect(errors, `unexpected: ${errors.join("\n")}`).toEqual([]);
  });

  it("still parses the un-prefixed spelling (unchanged)", async () => {
    const { errors } = await parseString(UNPREFIXED, { validate: true });
    expect(errors, `unexpected: ${errors.join("\n")}`).toEqual([]);
  });

  it("type-checks a bare head against the FIELD, not a shadowing parameter of another type (V4)", async () => {
    // `rename(name: int) { name := name }` emits `this._name = name` — an int
    // into a string field, TS2322 / CS0029.  It used to validate clean because
    // the head resolved to the int parameter.
    const mismatched = UNPREFIXED.replace("rename(name: string)", "rename(name: int)");
    const { diagnostics } = await parseString(mismatched, { validate: true });
    const hits = diagnostics.filter((d) => d.code === "loom.assign-type-mismatch");
    expect(hits.map((d) => d.message)).toEqual(["Cannot assign 'int' to 'string'."]);
  });

  it("does not blame an unresolved macro parameter type on the author (V4 follow-up)", async () => {
    // crudish's `update(items: LineItem[]) { items := items }` types its
    // parameter `unknown[]` in the language layer; once the bare head resolves
    // to the `LineItem[]` FIELD, that must stay suppressed like plain `unknown`
    // (it broke web/src/examples/subform-showcase.ddd and every corpus fixture
    // with a value-object array).
    const src = `
      system S { subdomain D { context C {
        valueobject LineItem { sku: string }
        aggregate Order with crudish { reference: string  items: LineItem[] }
        repository Orders for Order { }
      } } }`;
    const { diagnostics } = await parseString(src, { validate: true });
    expect(diagnostics.filter((d) => d.code === "loom.assign-type-mismatch")).toEqual([]);
  });

  // ---- the shadowing case, on four backends ------------------------------
  //
  // In each: the FIELD is written and the PARAMETER is read.  The two are
  // spelled differently enough per backend that a swap could not slip past.

  it("node writes the field and reads the parameter", () => {
    expect(bodyOf(fileAt(shadowed, PRODUCT.node), "public rename(")).toBe(
      [
        "public rename(name: string): void {",
        "    this._name = name;",
        "    this._assertInvariants();",
        "  }",
      ].join("\n"),
    );
  });

  it("dotnet writes the field and reads the parameter", () => {
    const body = bodyOf(fileAt(shadowed, PRODUCT.dotnet), "public void Rename(");
    expect(body).toContain("Name = name;");
  });

  it("java writes the field and reads the parameter", () => {
    const body = bodyOf(fileAt(shadowed, PRODUCT.java), "public void rename(");
    expect(body).toContain("this.name = name;");
  });

  it("python writes the field and reads the parameter", () => {
    const body = bodyOf(fileAt(shadowed, PRODUCT.python), "def rename(");
    expect(body).toContain("self._name = name");
  });

  // ---- the prefixed spelling is not a DIFFERENT program -------------------

  it("emits exactly what the renamed-parameter workaround emits", () => {
    // The identifier is the only thing that may differ: `this.name := name`
    // with a `name` parameter must lower to the same statement as
    // `name := newName` with a `newName` parameter, on every backend here.
    for (const path of Object.values(PRODUCT)) {
      expect(fileAt(shadowed, path), path).toBe(
        fileAt(renamed, path)
          .replaceAll("newName", "name")
          .replaceAll("NewName", "Name")
          // python snake-cases parameter names on the way out.
          .replaceAll("new_name", "name"),
      );
    }
  });

  // ---- the target type comes from the FIELD, not the parameter ------------

  it("takes the target type from the FIELD, not from the shadowing parameter", () => {
    // `adjust(total: decimal) { this.total := 0.50 }` — the FIELD is `money`.
    // The head must resolve against the field, so the literal elaborates for a
    // money target; resolving it against the shadowing `decimal` parameter
    // would elaborate for a decimal one.
    const prefixed = bodyOf(fileAt(shadowed, PRODUCT.node), "public adjust(");
    const implicit = bodyOf(fileAt(unprefixed, PRODUCT.node), "public adjust(");
    expect(prefixed).toContain(MONEY_LITERAL);
    // ... and so does the implicit spelling under the same shadow (M-T5.42,
    // V4).  It used to take the parameter's `decimal` and write a bare `0.50`
    // into a field the constructor holds as a `Decimal` — but the emitters
    // write the MEMBER for a bare head too, so `pathType` now types a head that
    // names a member as that member whether or not `this.` is spelled.
    expect(implicit).toContain(MONEY_LITERAL);
    expect(implicit).not.toContain("this._total = 0.50;");
  });

  // ---- the printer keeps the prefix ---------------------------------------

  it("prints `this.` back, so `unfold` ejects the source that was written", async () => {
    const { model } = await parseString(SHADOWED, { validate: true });
    const { AstUtils } = await import("langium");
    const agg = [...AstUtils.streamAst(model)].find(isAggregate);
    const printed = printStructural(agg!);
    expect(printed).toContain("this.name := name");
    expect(printed).toContain("this.total := 0.50");
  });
});

// ---------------------------------------------------------------------------
// The early branch in `lowerStatement`'s lvalue dispatch.
//
// Admitting `this.` at the head of an `LValue` also admits it on the CALL
// forms, and those are where the arms below matter: each resolves the head as a
// FREE name.  A `domainService` and an aggregate field may legitimately share a
// name, and without the early branch `this.rate.scaled(…)` — a member call on the
// FIELD — is claimed by the domain-service arm (`lv.call && lv.tail.length === 1
// && !env.locals.has(head)`) and lowers to an infrastructure-shaped
// `callKind: "domain-service"` call against a service the source never named.
// ---------------------------------------------------------------------------

describe("G3 — a this-rooted call is never resolved as a free name", () => {
  const COLLIDING = `
  context Pricing {
    valueobject Rate {
      pct: decimal
      function scaled(n: int): decimal { return pct * n }
    }
    aggregate Quote {
      rate: Rate
      operation refresh() {
        this.rate.scaled(2)
      }
    }
    repository Quotes for Quote { }
    // Same name as the aggregate's rate FIELD -- legal, and exactly the
    // collision the early branch exists to survive.
    domainService rate {
      operation scaled(n: int): decimal { return 1.0 }
    }
  }
`;

  it("lowers `this.rate.scaled(2)` against `this`, not against the same-named service", async () => {
    const { buildLoomModel } = await import("../_helpers/index.js");
    const { allContexts } = await import("../../src/ir/types/loom-ir.js");
    const loom = await buildLoomModel(COLLIDING);
    const quote = allContexts(loom)
      .flatMap((c) => c.aggregates)
      .find((a) => a.name === "Quote")!;
    const body = quote.operations.find((o) => o.name === "refresh")!.statements;
    expect(body).toHaveLength(1);
    const stmt = body[0]!;
    expect(stmt.kind).toBe("expression");
    const expr = stmt.kind === "expression" ? stmt.expr : undefined;
    // A member call whose receiver is the this-prop `rate` — the receiver
    // chain is rooted in `this`, NOT a `callKind: "domain-service"` call.
    expect(expr?.kind).toBe("method-call");
    const recv = expr && "receiver" in expr ? expr.receiver : undefined;
    expect(recv?.kind).toBe("member");
    expect(recv && recv.kind === "member" ? recv.member : undefined).toBe("rate");
    expect(recv && recv.kind === "member" ? recv.receiver.kind : undefined).toBe("this");
    expect(JSON.stringify(expr)).not.toContain("domain-service");
  });
});
