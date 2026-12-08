// A value object declared in ANOTHER context of the same system, consumed by
// the two aggregate shapes whose python emission reaches a value-object lookup
// outside the relational repository's own flattening.
//
// Every python VO lookup resolves through `findValueObjectInScope` (own ∪
// `siblingValueObjects`).  A context-local `ctx.valueObjects.find(...)` would
// miss a sibling VO, and a miss does not fail — it FALLS BACK to one opaque
// column named after the field.  These two sites take that path:
//
//   - `py-columns.columnsFor`, reached per context by `tphAssertNarrow` (and
//     `find-predicate`).  A TPH concrete's own required field is narrowed before
//     hydration with `assert row.<col> is not None`; a fallback narrows
//     `row.code` on a row model that declares only `code_value` — an
//     `AttributeError` on EVERY read of the aggregate.
//   - the event-sourced `to_wire`, which must nest the VO as `{"value": …}`; a
//     fallback puts the domain dataclass on the wire, which the route's pydantic
//     `response_model` rejects, so every read 500s.  `mypy --strict` cannot see
//     this one: `to_wire` returns `dict[str, object]`.
//
// The schema emitter never misses: it runs on the MERGED context
// (`renderPySchema(merged, …)`), where a sibling VO is an own one.  The callers
// above run PER CONTEXT.  That asymmetry is the whole defect class.
//
// WHY THIS FIXTURE SHAPE (experience_gathered.md §118): the defect needs a VO
// declared in context A and consumed in context B, with BOTH contexts on ONE
// python deployable — and the consumer must be a TPH concrete or an
// event-sourced aggregate.  The corpus row `vo-cross-context` carries the first
// two properties with a plain relational consumer only, so it passes over
// both of these sites.  The first test asserts this fixture keeps all three.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { pyFile } from "../../_helpers/python-layout.js";

const SRC = `
  system S {
    subdomain D {
      context A {
        published valueobject Code { value: string }
        aggregate Holder with crudish {
          name: string
          code: Code
          derived display: string = name
        }
        repository Holders for Holder { }
      }
      context B {
        event Opened { ledger: Ledger id, code: A.Code }
        aggregate Ledger persistedAs: eventLog {
          code: A.Code
          create open(code: A.Code) { emit Opened { ledger: id, code: code } }
          apply(e: Opened) { code := e.code }
        }
        repository Ledgers for Ledger { }

        abstract aggregate Party inheritanceUsing: sharedTable {
          label: string
          derived display: string = label
        }
        aggregate Shipper extends Party with crudish {
          code: A.Code
        }
        repository Shippers for Shipper { }
      }
    }
    storage primary { type: postgres }
    resource aState { for: A, kind: state, use: primary }
    resource bState { for: B, kind: state, use: primary }
    resource bLog { for: B, kind: eventLog, use: primary }
    deployable api { platform: python  contexts: [A, B]  dataSources: [aState, bState, bLog]  port: 3000 }
  }
`;

function pick(files: Map<string, string>, suffix: string): string {
  const f = pyFile(files, suffix);
  expect(f, `${suffix} not emitted`).toBeDefined();
  return f!;
}

/** Every `<attr>: Mapped[...]` the named row model declares. */
function declaredColumns(schema: string, rowClass: string): Set<string> {
  const from = schema.slice(schema.indexOf(`class ${rowClass}(`));
  const nextClass = from.indexOf("\nclass ", 1);
  const body = from.slice(0, nextClass === -1 ? undefined : nextClass);
  return new Set([...body.matchAll(/^\s{4}(\w+): Mapped\[/gm)].map((m) => m[1]!));
}

describe("python — a sibling-context value object on a TPH concrete and an event-sourced aggregate", () => {
  it("keeps the fixture's reaching shape", async () => {
    // §118: a fixture that loses the defect's shape keeps passing over it.
    const files = await generateSystemFiles(SRC);
    const schema = pick(files, "app/db/schema.py");
    // Both contexts on ONE python deployable (one schema.py, two pg schemas)…
    expect(schema).toContain('{"schema": "a"}');
    expect(schema).toContain('{"schema": "b"}');
    // …`Code` declared in A, so for B it is a sibling, not an own VO…
    expect(SRC.indexOf("published valueobject Code")).toBeGreaterThan(SRC.indexOf("context A"));
    expect(SRC.indexOf("published valueobject Code")).toBeLessThan(SRC.indexOf("context B"));
    // …and B's consumers really took the TPH and event-sourced paths.
    expect(schema).not.toContain("class ShipperRow(Base)");
    expect(declaredColumns(schema, "PartyRow")).toContain("kind");
    expect(pick(files, "app/db/repositories/ledger_repository.py")).toContain("_events");
  });

  it("TPH: narrows the flattened column before hydration, never the field name", async () => {
    const files = await generateSystemFiles(SRC);
    const repo = pick(files, "app/db/repositories/shipper_repository.py");
    expect(repo).toContain("assert row.code_value is not None");
    expect(repo).not.toContain("assert row.code is not None");
  });

  it("TPH: every column the hydrate reads is one PartyRow declares", async () => {
    // Ties the repository to its OWN schema.py: a fallback column is a name the
    // row model does not declare, so this catches any future divergence on the
    // read path, not just the one named above.
    const files = await generateSystemFiles(SRC);
    const declared = declaredColumns(pick(files, "app/db/schema.py"), "PartyRow");
    const repo = pick(files, "app/db/repositories/shipper_repository.py");
    const hydrate = repo.slice(repo.indexOf("def _hydrate"));
    const read = [...new Set([...hydrate.matchAll(/\brow\.(\w+)\b/g)].map((m) => m[1]!))];
    expect(read.length).toBeGreaterThan(0);
    for (const attr of read) {
      expect(declared, `read column ${attr} is not declared on PartyRow`).toContain(attr);
    }
  });

  it("event-sourced: to_wire nests the VO as a wire dict, not the domain dataclass", async () => {
    const files = await generateSystemFiles(SRC);
    const repo = pick(files, "app/db/repositories/ledger_repository.py");
    const toWire = repo.slice(repo.indexOf("def to_wire"));
    expect(toWire).toContain('"code": {"value": root.code.value},');
    expect(toWire).not.toContain('"code": root.code,');
  });
});
