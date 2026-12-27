// A table is named after a declaration's plural, so changing the plural (or
// writing none) changes the name.  Over a recorded chain that is a table rename
// or a refusal naming the fix, never a drop and a create.

import { describe, expect, it } from "vitest";
import type { MigrationStep, SchemaSnapshot } from "../../src/ir/types/migrations-ir.js";
import { MigrationDestructiveError } from "../../src/system/migrations-builder.js";
import { buildLoomModel } from "../_helpers/index.js";
import { schemaFromModule } from "../_helpers/live-schema.js";
import { chainStore, contextDeltas } from "../_helpers/migration-chains.js";
import { theSystem } from "../_helpers/system-view.js";

const model = (terms: string, person = "Person", migration = ""): string => `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      aggregate ${person} {
        name: string
        contains notes: Note[]
        entity Note { text: string }
      }
      aggregate Visit { visitor: ${person} id }
    }
  }
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  deployable api { platform: node, contexts: [Orders], dataSources: [st], port: 3000, serves: none }
}
${terms ? `language Shop { ${terms} }` : ""}
${migration}`;

const term = (name: string, plural: string): string => `term ${name} { plural: ${plural} }`;
const REGULAR = [term("Person", "Persons"), term("Note", "Notes"), term("Visit", "Visits")].join(
  " ",
);

/** The schema a chain holds after recording `src`; `stamped: false` is a chain
 *  recorded before tables carried their declaration. */
async function recorded(src: string, stamped = true): Promise<SchemaSnapshot> {
  const loom = await buildLoomModel(src);
  const snapshot = schemaFromModule(
    loom.systems[0]!.subdomains[0]!,
    undefined,
    () => "orders",
    undefined,
    () => "orders",
  );
  if (!stamped) for (const t of snapshot.tables) delete t.declaration;
  return snapshot;
}

async function next(src: string, baseline: SchemaSnapshot): Promise<MigrationStep[]> {
  const loom = await buildLoomModel(src);
  const [delta] = contextDeltas(
    theSystem(loom),
    chainStore(theSystem(loom), { Orders: baseline }),
    {
      tableRenameIntents: loom.tableRenameIntents,
    },
  );
  return delta?.steps ?? [];
}

const renames = (steps: MigrationStep[]): string[] =>
  steps.flatMap((s) => (s.op === "renameTable" ? [`${s.from}->${s.to}`] : [])).sort();
const ops = (steps: MigrationStep[]): string[] => steps.map((s) => s.op);

const refusal = (src: string, baseline: SchemaSnapshot): Promise<string> =>
  next(src, baseline).then(
    () => "",
    (e: unknown) => {
      expect(e).toBeInstanceOf(MigrationDestructiveError);
      return (e as Error).message;
    },
  );

describe("a plural change over a recorded chain", () => {
  it("renames the tables when the declared plural changes", async () => {
    const steps = await next(
      model([term("Person", "People"), term("Note", "Notes"), term("Visit", "Visits")].join(" ")),
      await recorded(model(REGULAR)),
    );
    expect(renames(steps)).toEqual(["persons->people"]);
    expect(ops(steps)).not.toContain("dropTable");
    expect(ops(steps)).not.toContain("createTable");
  });

  it("renames a part's table too", async () => {
    const steps = await next(
      model(
        [term("Person", "Persons"), term("Note", "Remarks"), term("Visit", "Visits")].join(" "),
      ),
      await recorded(model(REGULAR)),
    );
    expect(renames(steps)).toEqual(["notes->remarks"]);
    expect(ops(steps)).not.toContain("dropTable");
  });

  it("renames the tables when the dictionary is removed", async () => {
    const steps = await next(model(""), await recorded(model(REGULAR)));
    expect(renames(steps)).toEqual(["notes->note", "persons->person", "visits->visit"]);
    expect(ops(steps)).not.toContain("dropTable");
  });

  it("refuses over an unstamped chain, naming the term that keeps each table", async () => {
    const message = await refusal(model(""), await recorded(model(REGULAR), false));
    expect(message).toContain('Table "persons" would be dropped and "person" created');
    expect(message).toContain("term Person { plural: Persons }");
    expect(message).toContain("term Visit { plural: Visits }");
    expect(message).toContain("term Note { plural: Notes }");
  });

  it("derives nothing over an unstamped chain once the plurals are declared", async () => {
    expect(await next(model(REGULAR), await recorded(model(REGULAR), false))).toEqual([]);
  });
});

describe("a declared rename reads the old table name from the chain", () => {
  const RENAME = 'migration "m" { Person -> Human }';
  const AFTER = [term("Human", "Humans"), term("Note", "Notes"), term("Visit", "Visits")].join(" ");

  it("without the old name's term, over a stamped chain with an irregular plural", async () => {
    const before = [term("Person", "People"), term("Note", "Notes"), term("Visit", "Visits")].join(
      " ",
    );
    const steps = await next(model(AFTER, "Human", RENAME), await recorded(model(before)));
    expect(renames(steps)).toEqual(["people->humans"]);
    expect(ops(steps)).not.toContain("dropTable");
  });

  it("without the old name's term, over an unstamped chain", async () => {
    const steps = await next(model(AFTER, "Human", RENAME), await recorded(model(REGULAR), false));
    expect(renames(steps)).toEqual(["persons->humans"]);
    expect(ops(steps)).not.toContain("dropTable");
  });
});
