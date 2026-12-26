// `Agg.create(…) ignoring X` — what the clause is allowed to say.  The values it
// keeps on the row are asserted at runtime by the `ignoring-on-create` corpus
// fixture; this file holds the refusals, and the absence of the node plumbing
// in a project that never writes the clause.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { diagCodes, lspCodes } from "../_helpers/diagnostics.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { parseErrorsOf, parseString } from "../_helpers/parse.js";

const IMPORT_ALL = "createdAt: cmd.at, createdBy: cmd.by, updatedAt: cmd.at, updatedBy: cmd.by";

interface Shape {
  create: string;
  header?: string;
  platform?: string;
}

const SYS = ({ create, header, platform }: Shape) => `
  system Shop {
    user { id: string }
    auth { provider: keycloak  enforcement: opt }
    subdomain Sales {
      context Sales has handlers {
        aggregate Note is ${header ?? "timestamped, attributed, optimisticallyConcurrent has crud"} {
          text: string
          secretly: string managed = "x"
        }
        command Import { text: string, at: datetime, by: string }
        commandHandler ImportHandler(cmd: Import): Note id {
          let n = ${create}
          return n.id
        }
      }
    }
    api SalesApi has routes(of: Sales) { route POST "/import" -> Sales.ImportHandler }
    storage pg { type: postgres }
    resource shopState { for: Sales, kind: state, use: pg }
    deployable d { platform: ${platform ?? "node"}, contexts: [Sales], dataSources: [shopState], serves: SalesApi, port: 4000, auth: required }
  }
  language Domain { term Note { plural: Notes } }
`;

/** Every `loom.*` code the source draws, from whichever phase. */
const codes = async (shape: Shape): Promise<string[]> => {
  const { model, doc } = await parseString(SYS(shape), { validate: true });
  const ast = lspCodes(doc.diagnostics ?? []);
  const ir = diagCodes(
    validateLoomModel(enrichLoomModel(lowerModel(model))).filter((d) => d.severity === "error"),
  );
  return [...new Set([...ast, ...ir])];
};

describe("`create(…) ignoring <capability>`", () => {
  it("accepts an import that supplies every ignored field", async () => {
    expect(
      await codes({
        create: `Note.create(text: cmd.text, ${IMPORT_ALL}) ignoring timestamped, attributed`,
      }),
    ).toEqual([]);
    expect(
      await codes({ create: `Note.create(text: cmd.text, ${IMPORT_ALL}) ignoring *` }),
    ).toEqual([]);
  });

  it("requires every field the ignored capability stamps", async () => {
    expect(
      await codes({
        create: "Note.create(text: cmd.text, createdAt: cmd.at) ignoring timestamped",
      }),
    ).toContain("loom.ignoring-create-missing-field");
  });

  it("still refuses a server-owned field the ignored capability does not stamp", async () => {
    for (const extra of ["createdBy: cmd.by", 'secretly: "y"']) {
      expect(
        await codes({
          create: `Note.create(text: cmd.text, createdAt: cmd.at, updatedAt: cmd.at, ${extra}) ignoring timestamped`,
        }),
      ).toContain("loom.create-server-field");
    }
  });

  it("types a supplied stamp field", async () => {
    expect(
      await codes({
        create:
          "Note.create(text: cmd.text, createdAt: null, updatedAt: cmd.at) ignoring timestamped",
      }),
    ).toContain("loom.create-field-type");
  });

  it("never skips the tenant", async () => {
    expect(await codes({ create: "Note.create(text: cmd.text) ignoring tenantOwned" })).toContain(
      "loom.ignoring-create-tenant",
    );
  });

  it("refuses a name that stamps nothing", async () => {
    for (const cap of ["optimisticallyConcurrent", "nonsense"]) {
      expect(await codes({ create: `Note.create(text: cmd.text) ignoring ${cap}` })).toContain(
        "loom.ignoring-create-no-stamp",
      );
    }
    expect(
      await codes({
        header: "optimisticallyConcurrent has crud",
        create: "Note.create(text: cmd.text) ignoring *",
      }),
    ).toContain("loom.ignoring-create-no-stamp");
  });

  it("is refused by a frozen backend", async () => {
    expect(
      await codes({
        platform: "java",
        create: `Note.create(text: cmd.text, ${IMPORT_ALL}) ignoring *`,
      }),
    ).toContain("loom.target-frozen-unsupported");
  });

  it("says why `ignoring` cannot sit on an aggregate", async () => {
    const errors = parseErrorsOf("context C { aggregate A ignoring tenantOwned { name: string } }");
    expect(errors.join("\n")).toContain("'ignoring' cannot sit on an aggregate");
  });

  // Absence: nothing boots that could observe a slot no create fills.
  it("adds no plumbing to a project that never writes the clause", async () => {
    const files = await generateSystemFiles(SYS({ create: "Note.create(text: cmd.text)" }));
    const domain = [...files].find(([path]) => path.endsWith("/note.ts"))?.[1];
    expect(domain).toBeDefined();
    expect(domain).not.toContain("_imported");
    expect(domain).not.toContain("_supplied");
  });
});
