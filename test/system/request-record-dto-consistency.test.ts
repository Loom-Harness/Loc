// The declared command records and the backend request DTOs describe the same
// request, from two sources.
//
// The reference OpenAPI document and `ddd diff` read a request's contract off its
// declared `command` record (`Create<Agg>Command`, `<Op><Agg>Command`).  Every
// backend's request-DTO / request-schema emitter reads the IR inputs
// instead: a state-based aggregate's canonical create takes
// `createInputFields(agg)` and its input-only params, an event-sourced one its single `create` action's
// params, and an operation its params.  A record addressing one existing
// aggregate states its `id` ahead of those inputs — the field the route's
// `{id}` binds, which no DTO carries because it never rides in the body — so
// the comparison expects it there and nowhere else.  While the two sources coexist, a
// request field one adds and the other omits is a breaking change the diff
// never sees.  This census holds them equal — name, order, optionality and
// type — over every served aggregate in the corpus, until the emitters read the
// records themselves and the census has nothing left to compare.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { createInputFields } from "../../src/ir/enrich/wire-projection.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { inputOnlyCreateParams } from "../../src/ir/plan/input-only-create.js";
import type { ExprIR, PayloadIR, TypeIR } from "../../src/ir/types/loom-ir.js";
import { emitsRestCreate } from "../../src/ir/util/canonical-lifecycle.js";
import { declaredResponseFor } from "../../src/ir/util/declared-response.js";
import { upperFirst } from "../../src/util/naming.js";
import { expectReach } from "../_helpers/census-reach.js";
import { dddSourceOf, trackedDddFiles } from "../_helpers/ddd-corpus.js";
import { parseString } from "../_helpers/parse.js";

interface Input {
  name: string;
  optional: boolean;
  type: TypeIR;
  default?: ExprIR;
}

/** One request input, with optionality read off either spelling (`optional`
 *  flag or an `optional` type wrapper) so the two sources compare on meaning.
 *  A default compares by value, without the source span it was read from. */
function input(f: Input): string {
  const inner = f.type.kind === "optional" ? f.type.inner : f.type;
  return JSON.stringify(
    {
      name: f.name,
      optional: f.optional || f.type.kind === "optional",
      type: inner,
      default: f.default,
    },
    // `unchecked` is a storage fact; the request carries the same id either way.
    (key, value) => (SPAN_KEYS.has(key) || key === "unchecked" ? undefined : value),
  );
}

const SPAN_KEYS = new Set(["span", "origin"]);

function recordInputs(rec: PayloadIR): string[] {
  return rec.fields.map((f) => input({ ...f, optional: f.optional }));
}

function dtoInputs(inputs: readonly Input[]): string[] {
  return inputs.map(input);
}

describe("command records agree with the request DTOs (corpus census)", () => {
  it("every served create and operation has a command record equal to its DTO inputs", async () => {
    const drift: string[] = [];
    let compared = 0;
    for (const file of trackedDddFiles().filter(
      (f) => f.startsWith("test/fixtures/corpus/") && f.endsWith(".ddd"),
    )) {
      const { model, errors } = await parseString(dddSourceOf(file), { validate: true });
      expect(errors, `${file}: corpus fixture must parse`).toEqual([]);
      const loom = enrichLoomModel(lowerModel(model));
      for (const sys of loom.systems) {
        for (const sd of sys.subdomains) {
          for (const ctx of sd.contexts) {
            const record = (name: string) =>
              ctx.payloads.find((p) => p.kind === "command" && p.name === name);
            const compare = (name: string, dto: readonly Input[]) => {
              const rec = record(name);
              // A served request with no record at all is not this test's to report;
              // it compares the records that exist.
              if (!rec) return;
              compared++;
              const want = dtoInputs(dto);
              const have = recordInputs(rec);
              if (JSON.stringify(want) !== JSON.stringify(have)) {
                drift.push(
                  `${file}: ${name}\n  dto:    ${want.join(", ")}\n  record: ${have.join(", ")}`,
                );
              }
            };
            /** `id: <Agg> id`, the field an operation's record states first. */
            const idInput = (aggName: string): Input => ({
              name: "id",
              type: { kind: "id", targetName: aggName },
              optional: false,
            });
            for (const agg of ctx.aggregates) {
              if (!declaredResponseFor(ctx.payloads, agg)) continue;
              if (!ctx.repositories.some((r) => r.aggregateName === agg.name)) continue;
              if (emitsRestCreate(agg)) {
                const es = agg.persistedAs === "eventLog" ? agg.creates[0] : undefined;
                const dto: Input[] = es
                  ? es.params.map((p) => ({
                      name: p.name,
                      type: p.type,
                      optional: false,
                      default: p.default,
                    }))
                  : [
                      ...createInputFields(agg).map((f) => ({
                        name: f.name,
                        type: f.type,
                        optional: !!f.optional,
                        default: f.default,
                      })),
                      // An input-only create param rides the request too.
                      ...inputOnlyCreateParams(agg).map((p) => ({
                        name: p.name,
                        type: p.type.kind === "optional" ? p.type.inner : p.type,
                        optional: p.type.kind === "optional",
                      })),
                    ];
                const verb = es?.name ? upperFirst(es.name) : "Create";
                compare(`${verb}${agg.name}Command`, dto);
              }
              for (const op of agg.operations) {
                if (op.visibility !== "public") continue;
                compare(`${upperFirst(op.name)}${agg.name}Command`, [
                  idInput(agg.name),
                  ...op.params.map((p) => ({
                    name: p.name,
                    type: p.type,
                    optional: false,
                    default: p.default,
                  })),
                ]);
              }
            }
          }
        }
      }
    }
    // The denominator: a census over an empty population proves nothing.
    expectReach("compared requests", compared, 800);
    expect(drift).toEqual([]);
  }, 180_000);
});
