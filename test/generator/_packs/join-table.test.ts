// Gate for D-REFCOLL-SET (docs/decisions).
import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { generateBackendFiles, parseString, toLoomModel } from "../../_helpers/index.js";
import { nodeFile } from "../../_helpers/node-layout.js";
import { withPlurals } from "../../_helpers/plurals.js";

// Reference collections (`field: Target id[]`) persist as many-to-many
// join tables (zero new grammar — any aggregate field whose type is a
// collection of references gets one).  These tests pin the three seams:
// schema emission, repository load/save diff-sync, and the membership
// query (`this.<refColl>.contains(param)`) lowering.

const SRC = `
  context Roster {
    aggregate Pokemon { species: string }
    aggregate Trainer {
      name: string
      party: Pokemon id[]
      caught: Pokemon id[]
    }
    criterion TrainersHoldingInParty(pokemon: Pokemon id) of Trainer = this.party.contains(pokemon)
    query HoldingInParty { pokemon: Pokemon id }
    queryHandler HoldingInParty(q: HoldingInParty): Trainer[] {
      let r = Trainer.all(TrainersHoldingInParty(q.pokemon))
      return r
    }
  }
`;

describe("reference-collection join tables (TS/Hono)", () => {
  it("emits a join table per T id[] field with a composite PK (set semantics, no ordinal), off the owner row", async () => {
    const schema = nodeFile(await generateBackendFiles(withPlurals(SRC), "node"), "db/schema.ts")!;
    expect(schema).toMatch(/rosterSchema\.table\("trainer_party"/);
    expect(schema).toMatch(/rosterSchema\.table\("trainer_caught"/);
    expect(schema).toMatch(/primaryKey\(\{ columns: \[table\.trainerId, table\.pokemonId\] \}\)/);
    // `Id<T>[]` is contractually a set (membership only, no order): the
    // composite PK is the whole row, so the join table carries NO ordinal
    // column.  Deterministic read-back order is a read-time projection
    // (ORDER BY the target FK id), not stored state.
    const partyTable = schema.slice(
      schema.indexOf('rosterSchema.table("trainer_party"'),
      schema.indexOf('rosterSchema.table("trainer_caught"'),
    );
    expect(partyTable).not.toMatch(/ordinal/);
    // (Tables live in the context's Postgres schema, `rosterSchema.table(…)`.)
    // The owner table must NOT carry the reference-collection columns.
    const trainersTable = schema.slice(
      schema.indexOf('rosterSchema.table("trainers"'),
      schema.indexOf('rosterSchema.table("trainer_party"'),
    );
    expect(trainersTable).not.toMatch(/party/);
    expect(trainersTable).not.toMatch(/caught/);
  });

  it("hydrates from the join table ordered by the target FK id and diff-syncs rows on save", async () => {
    const repo = (await generateBackendFiles(withPlurals(SRC), "node")).get(
      "roster/trainer.repository.ts",
    )!;
    // load: select target ids for the owner, ordered by the target FK id
    // (deterministic, content-addressed), branded back
    expect(repo).toMatch(
      /from\(schema\.trainerParty\)\.where\(eq\(schema\.trainerParty\.trainerId, id\)\)\.orderBy\(schema\.trainerParty\.pokemonId\)/,
    );
    expect(repo).toMatch(/Ids\.PokemonId\(row\.targetId\)/);
    // save: delete removed pairs, then insert current ones — the pair IS
    // the whole row, so it's a plain composite-PK no-op upsert (no payload)
    expect(repo).toMatch(/removedPartyIds/);
    expect(repo).not.toMatch(/ordinal/);
    expect(repo).toMatch(
      /onConflictDoNothing\(\{ target: \[schema\.trainerParty\.trainerId, schema\.trainerParty\.pokemonId\] \}\)/,
    );
  });

  it("lowers this.<refColl>.contains(param) to a join-table subquery", async () => {
    const repo = (await generateBackendFiles(withPlurals(SRC), "node")).get(
      "roster/trainer.repository.ts",
    )!;
    expect(repo).toMatch(
      /inArray\(schema\.trainers\.id, sql`\(select \$\{schema\.trainerParty\.trainerId\} from \$\{schema\.trainerParty\}/,
    );
    expect(repo).toMatch(/where \$\{eq\(schema\.trainerParty\.pokemonId, pokemon\)\}/);
  });

  it("admits this.<refColl>.contains(p) as queryable but still rejects .count", async () => {
    const okSrc = `
      context Roster {
        aggregate Pokemon { species: string }
        aggregate Trainer { name: string  party: Pokemon id[] }
        criterion TrainersHolding(pokemon: Pokemon id) of Trainer = this.party.contains(pokemon)
        query Holding { pokemon: Pokemon id }
        queryHandler Holding(q: Holding): Trainer[] {
          let r = Trainer.all(TrainersHolding(q.pokemon))
          return r
        }
      }
    `;
    const ok = toLoomModel((await parseString(withPlurals(okSrc))).model);
    expect(validateLoomModel(ok).filter((d) => d.severity === "error")).toEqual([]);

    const badSrc = `
      context Roster {
        aggregate Pokemon { species: string }
        aggregate Trainer { name: string  party: Pokemon id[] }
        criterion TrainersBig of Trainer = this.party.count > 0
        query Big { }
        queryHandler Big(q: Big): Trainer[] {
          let r = Trainer.all(TrainersBig)
          return r
        }
      }
    `;
    const bad = toLoomModel((await parseString(withPlurals(badSrc))).model);
    expect(
      validateLoomModel(bad).some((d) => d.severity === "error" && /not queryable/.test(d.message)),
    ).toBe(true);
  });
});
