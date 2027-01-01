import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";
import { parseString } from "../_helpers/index.js";

// ---------------------------------------------------------------------------
// `version` is ordinary domain data; the concurrency counter is `rowVersion`.
//
// `optimisticallyConcurrent` splices `token rowVersion: int = 1` (column
// `row_version`) into the aggregate that applies it.  `version` is plain data of
// any type, and only a field that lands on the counter's own member or column is
// refused — except the `rowVersion: int` the capability itself splices, which is
// what the structural printer / "unfold macro" ejects and so has to re-parse.
// ---------------------------------------------------------------------------

const system = (field: string) => `
system Probe {
  subdomain Ops {
    context Ops has handlers {
      aggregate Release is optimisticallyConcurrent, has crud {
        ${field}
        notes: string
      }
    }
  }
  api OpsApi has routes(of: Ops)
  storage primary { type: postgres }
  resource opsState { for: Ops, kind: state, use: primary }
  deployable svc {
    platform: node
    contexts: [Ops]
    resources: [opsState]
    serves: OpsApi
    port: 4000
  }
}
`;

describe("a user `version` field is plain data", () => {
  for (const field of ["immutable version: int = 1", "version: string", "version: decimal"]) {
    it(`accepts \`${field}\` and keeps the counter on its own column`, async () => {
      const files = await generateSystemFiles(system(field));
      const sql = [...files].find(([p]) => p.endsWith("_ops_initial.sql"))?.[1] ?? "";
      expect(sql).toContain(`"row_version" INTEGER NOT NULL DEFAULT 1`);
      // The user's `version` is its own column: the counter never aliases it.
      expect(sql.match(/"row_version" INTEGER/g)).toHaveLength(1);
      expect(sql).toMatch(/"version" (INTEGER|TEXT|DECIMAL)/);
      const repo = files.get("svc/ops/release.repository.ts") ?? "";
      // The read/compare/bump names the counter, never the user's field.
      expect(repo).toContain("const expected = expectedVersion ?? loadedVersion(release);");
      expect(repo).toContain("rowVersion: expected + 1");
      expect(repo).not.toMatch(/\bversion: expected/);
    });
  }

  it("leaves an aggregate with no such field on the normal splice path", async () => {
    const files = await generateSystemFiles(system(""));
    const sql = [...files].find(([p]) => p.endsWith("_ops_initial.sql"))?.[1] ?? "";
    expect(sql).toContain(`"row_version" INTEGER NOT NULL DEFAULT 1`);
    expect(sql).not.toMatch(/"version"/);
  });
});

describe("loom.version-field-collision — a field on the counter's member or column", () => {
  for (const field of [
    "rowVersion: string",
    "rowVersion: int?",
    "row_version: int",
    "RowVersion: int",
  ]) {
    it(`refuses \`${field}\` (default-on versioning)`, async () => {
      const { errors } = await parseString(system(field));
      const name = field.split(":")[0];
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain(
        `field '${name}' on aggregate 'Release' collides with Loom's optimistic-concurrency counter 'rowVersion' (column 'row_version')`,
      );
      // Actionable: it names both ways out.
      expect(errors[0]).toContain("'version' is an ordinary field name");
      expect(errors[0]).toContain("declare it 'rowVersion: int'");
    });
  }

  const src = (field: string, caps: string) => `
    system S {
      subdomain Sub { context Ops {
        aggregate Release ${caps} {
          ${field}
          name: string
        }
      } }
    }
  `;

  it("refuses it when the capability was asked for by name — once, not twice", async () => {
    const { errors } = await parseString(
      src("rowVersion: string", "has crud, is optimisticallyConcurrent"),
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/field 'rowVersion' on aggregate 'Release' collides/);
  });

  it("refuses it through a context-level application too", async () => {
    const { errors } = await parseString(`
      system S {
        subdomain Sub { context Ops is optimisticallyConcurrent {
          aggregate Release has crud {
            rowVersion: string
            name: string
          }
        } }
      }
    `);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/field 'rowVersion' on aggregate 'Release' collides/);
  });

  it("reads `token rowVersion: int` — what unfold ejects — as the counter", async () => {
    const files = await generateSystemFiles(system("token rowVersion: int = 1"));
    const sql = [...files].find(([p]) => p.endsWith("_ops_initial.sql"))?.[1] ?? "";
    expect(sql).toContain(`"row_version" INTEGER NOT NULL DEFAULT 1`);
    const repo = files.get("svc/ops/release.repository.ts") ?? "";
    expect(repo).toContain("rowVersion: expected + 1");
    const { errors } = await parseString(
      src("rowVersion: int", "has crud, is optimisticallyConcurrent"),
    );
    expect(errors).toEqual([]);
  });

  it("does not fire on an event-sourced aggregate, which carries no counter", async () => {
    // AST-phase errors only (`parseString`); the IR-phase "no backend hosts
    // this event-sourced context" refusal is unrelated to the counter.
    const { errors } = await parseString(src("rowVersion: int", "persistedAs: eventLog"));
    expect(errors).toEqual([]);
  });

  const without = (field: string, platform = "node") =>
    system(field)
      .replace("is optimisticallyConcurrent, has crud", "has crud")
      .replace("platform: node", `platform: ${platform}`);

  // Without the capability the counter is still a column of every row on node.
  for (const field of ["rowVersion: string", "rowVersion: int", "row_version: int"]) {
    it(`refuses \`${field}\` on an aggregate without the capability`, async () => {
      await expect(generateSystemFiles(without(field))).rejects.toThrow(
        /collides with the version counter every row has \(column 'row_version'\)/,
      );
    });
  }

  const withPart = (member: string, shape: string) =>
    without(`contains ${member}: Bit[]  entity Bit { k: int }`).replace(
      "use: primary }",
      `use: primary, shape: { Release: ${shape} } }`,
    );

  for (const member of ["rowVersion", "row_version"]) {
    it(`refuses a part \`${member}\` an embedded row holds in a column`, async () => {
      await expect(generateSystemFiles(withPart(member, "embedded"))).rejects.toThrow(
        /collides with the version counter every row has \(column 'row_version'\)/,
      );
    });
  }

  it("takes a part of that name with a table of its own, beside the counter", async () => {
    const files = await generateSystemFiles(withPart("rowVersion", "relational"));
    const sql = [...files].find(([p]) => p.endsWith("_ops_initial.sql"))?.[1] ?? "";
    expect(sql).toContain(`"row_version" INTEGER NOT NULL DEFAULT 1`);
  });

  it("leaves that field to a frozen backend, which has no such column", async () => {
    await expect(
      generateSystemFiles(without("rowVersion: string", "python")),
    ).resolves.toBeDefined();
  });
});
