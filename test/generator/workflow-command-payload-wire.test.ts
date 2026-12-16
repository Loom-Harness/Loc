// A `command`-typed workflow `create` parameter must have a WIRE TYPE on
// every backend (#2864 D7 / T2, mission M-T6.67a).
//
// `create(c: FileClaim)`, where `FileClaim` is a declared `command`, is the
// explicit-command starter `docs/workflow.md` documents, and `docs/payloads.md`
// §1 names a workflow `create` / `handle` parameter as the FIRST position
// where a payload is admissible as a type.  Every backend emitted a request
// record referencing a wire type for the payload, and NO backend emitted that
// type:
//
//   node    `z.object({ c: z.unknown() })`     — compiles, no contract at all;
//                                                every `c.<field>` is TS18046
//   python  `c: FileClaimResponse`             — undefined name
//   java    `record …Request(FileClaimResponse c)` — undefined type
//   dotnet  the same, PLUS `record …Command(FileClaim C)` naming an
//           undefined DOMAIN record
//   elixir  `c: …Schemas.FileClaimResponse`    — no `file_claim_response.ex`
//
// A payload record is a flat record — the same shape a value object already
// gets a wire type for — so each backend now emits it.  Three things are
// pinned per backend, because fixing only the first trades one compile error
// for another:
//
//   1. the WIRE record exists, under the name the request DTO references;
//   2. the request DTO's field is typed by it (NOT `unknown`);
//   3. the param is COERCED to its domain form before the body reads it —
//      an `X id` field has to arrive branded or the first
//      `Agg.create({ ref: c.<idField> })` downstream is a type error.
//
// The workflow here is deliberately STATELESS.  #2850 (M-T6.60 / F58) owns the
// command-create receiver + saga-row seam, and its correlation rule is "the
// create param that name-matches the correlation field" — a payload param
// named `c` never name-matches, so this shape is outside that fix either way.
// Keeping the workflow stateless keeps the two concerns from overlapping.

import { describe, expect, it } from "vitest";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/index.js";
import { javaRequiredSets } from "../_helpers/java-openapi-annotations.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const system = (platform: string) => `
  system ClaimIntake {
    subdomain Claims {
      context Claims with scaffoldHandlers {
        aggregate Cargo with crudish { code: string }
        repository Cargos for Cargo { }
        aggregate Claim with crudish {
          cargo: Cargo id
          description: string
          amount: money
          note: string?
        }
        repository Claims for Claim { }
        command FileClaim {
          cargo: Cargo id
          description: string
          amount: money
          note: string?
        }
        workflow ClaimHandling {
          create(c: FileClaim) {
            let claim = Claim.create(
              cargo: c.cargo,
              description: c.description,
              amount: c.amount,
              note: c.note
            )
          }
        }
      }
    }
    api ClaimsApi with scaffoldApi(of: Claims)
    storage pg { type: postgres }
    resource claimsState { for: Claims, kind: state, use: pg }
    deployable d {
      platform: ${platformSource(platform)}
      contexts: [Claims]
      dataSources: [claimsState]
      serves: ClaimsApi
      port: 4000
    }
  }
`;

/** Every emitted file joined — the payload's wire record lands in a different
 *  file per backend (an own module on elixir, the pooled workflows file on
 *  node/python, a per-record file on java/dotnet), and this test is about the
 *  TYPE existing, not about where each backend files it. */
const allFiles = async (platform: string): Promise<string> => {
  const files = await generateSystemFiles(system(platform));
  return [...files.values()].join("\n\n");
};

const fileNames = async (platform: string): Promise<string[]> => {
  const files = await generateSystemFiles(system(platform));
  return [...files.keys()];
};

describe("a command-typed workflow create param carries a wire type (#2864 D7/T2)", () => {
  it("node: the request schema is the payload's own fields, flat, not z.unknown()", async () => {
    const out = await allFiles("node");
    // The body IS the record: its fields sit at the top of the request object,
    // with no `c` key around them and no separate payload schema…
    expect(out).toContain(`const ClaimHandlingRequest = z.object({`);
    expect(out).toContain(`  cargo: UuidString,`);
    expect(out).not.toContain(`  c: FileClaimResponse,`);
    expect(out).not.toContain(`const FileClaimResponse = z.object({`);
    // …and the uncontracted shape is gone.
    expect(out).not.toContain(`  c: z.unknown(),`);
  });

  it("node: the payload param is coerced to its domain form (branded id)", async () => {
    // Without this the body's `Claim.create({ cargo: c.cargo })` is TS2322 —
    // `string` is not assignable to the branded `CargoId`.
    expect(await allFiles("node")).toContain(
      `const c = { cargo: Ids.CargoId(body.cargo), description: body.description, amount: body.amount, note: (body.note == null ? null : body.note) };`,
    );
  });

  it("node: a money field inside the payload schema imports moneySchema", async () => {
    // Scoped to the WORKFLOWS file on purpose.  Asserted over the joined
    // output this passes vacuously — every per-aggregate routes file already
    // imports `moneySchema`, so the assertion never reaches the file under
    // test (`experience_gathered.md` §59's "a check that never reaches the
    // thing it names").  The workflows file is the one that renders
    // `amount: moneySchema` in the payload schema and never imported it.
    const files = await generateSystemFiles(system("node"));
    const workflows = files.get("d/host/workflows.ts");
    expect(workflows, "d/http/workflows.ts emitted").toBeDefined();
    expect(workflows).toContain(`amount: moneySchema,`);
    expect(workflows).toContain(`import { moneySchema } from "../platform/lib/schemas";`);
  });

  it("java: the new component carries a required set in the OpenAPI customizer", async () => {
    // springdoc marks nothing required on a plain record, while the other four
    // backends all publish one for this component (zod / pydantic derive it,
    // .NET carries `[Required]`).  Without this the component lands as a fresh
    // `required-only-java` row in the 5-way parity diff.  `note` is optional
    // and must be absent from the set.
    const files = await generateSystemFiles(system("java"));
    expect(javaRequiredSets(files).get("FileClaimResponse")).toEqual([
      "amount",
      "cargo",
      "description",
    ]);
  });

  it("dotnet: the domain record survives the ambient-kernel prune", async () => {
    // `pruneUnreferencedAmbientKernel` reads `Domain/ValueObjects/<X>.cs` as
    // "declares the type X" and drops the file when nothing else names X — so
    // the record must live in a file named for the type, not in a pooled one
    // (in whichever project the layout places it).
    expect((await fileNames("dotnet")).some((f) => f.endsWith("/FileClaim.cs"))).toBe(true);
  });

  it("the frozen four publish the SAME OpenAPI component name for the payload", async () => {
    // Their request DTOs agree on the `<Payload>Response` spelling (their
    // shared wire-type mappers render an `entity` reference that way).  Node
    // spreads the record into its request body and publishes no such component.
    for (const platform of ["dotnet", "python", "java", "elixir"]) {
      expect(await allFiles(platform), platform).toContain("FileClaimResponse");
    }
  });
});

// A payload field that is itself a VALUE OBJECT — the same dangling-reference
// class, one level down.  `collectReachableTypes` descends through a value
// object's fields but not through a payload's (a payload leaf is an `entity`),
// so a closure seeded from `wf.params` alone misses a VO reachable only
// THROUGH a payload, and the emitted `<Payload>Response` then names a
// `<Vo>Request` / `<Vo>Schema` no pass emitted.  `workflowParamTypeSeeds` is
// the shared seed list that closes it.
const voFieldSystem = (platform: string) => `
  system VoField {
    subdomain S {
      context S with scaffoldHandlers {
        valueobject Money2 { amount: decimal  currency: string }
        aggregate Claim with crudish { total: Money2 }
        repository Claims for Claim { }
        command FileClaim { total: Money2 }
        workflow ClaimHandling {
          create(c: FileClaim) {
            let cl = Claim.create(total: c.total)
          }
        }
      }
    }
    api A with scaffoldApi(of: S)
    storage pg { type: postgres }
    resource st { for: S, kind: state, use: pg }
    deployable d { platform: ${platformSource(platform)} contexts: [S] dataSources: [st] serves: A port: 4000 }
  }
`;

const voFieldFiles = async (platform: string): Promise<string> => {
  const files = await generateSystemFiles(voFieldSystem(platform));
  return [...files.values()].join("\n\n");
};

describe("a value object reached only through a payload param still resolves", () => {
  it("node: the payload schema's VO field references an emitted Money2Schema", async () => {
    const files = await generateSystemFiles(voFieldSystem("node"));
    const workflows = files.get("d/host/workflows.ts");
    expect(workflows).toContain(`const Money2Schema = z.object({`);
    expect(workflows).toContain(`  total: Money2Schema,`);
    expect(workflows).toContain(
      `const c = { total: new Money2(body.total.amount, body.total.currency) };`,
    );
  });

  it("java: the payload wire record imports Money2Request and the mapper exists", async () => {
    const out = await voFieldFiles("java");
    expect(out).toContain(`import com.loom.d.s.application.requests.Money2Request;`);
    expect(out).toContain(`private static Money2 toMoney2(Money2Request request, String at) {`);
    expect(out).toContain(`return new FileClaim(toMoney2(request.total(), at + "/total"));`);
  });
});
