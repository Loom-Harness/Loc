// What an entry discloses is decided once, in `src/ir/plan/disclosures.ts`.
//
//   one source   no other module derives whose data a field is, or which fields
//                an answer discloses.  A second derivation would record other
//                people's names than the checks admitted.
//   agreement    the fact and the mask points of change C answer the same
//                question about different properties: which hidden fields an
//                answer carries.  With every masked field of the corpus tagged,
//                whatever a serializer redacts, a join withholds or a body
//                answers in clear must be among what the fact lists.  A read the
//                fact misses is one nobody would record.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { copiedDisclosures, entryDisclosures } from "../../src/ir/plan/disclosures.js";
import { entrySurface } from "../../src/ir/plan/entry-surface.js";
import { gatheredRead, joinedMembers, maskCovers } from "../../src/ir/plan/gathered-read.js";
import { maskedAnswers } from "../../src/ir/plan/mask-answers.js";
import {
  allContexts,
  type BoundedContextIR,
  type EnrichedLoomModel,
  type FieldIR,
} from "../../src/ir/types/loom-ir.js";
import { fieldMask } from "../../src/ir/util/mask-of.js";
import { responseMaskPlan, type WireMaskPlan } from "../../src/ir/util/response-wire.js";
import { deployableView } from "../../src/ir/util/tenancy-view.js";
import { expectReach } from "../_helpers/census-reach.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { corpusSourceFor } from "../fixtures/corpus/harness.js";
import { CORPUS } from "../fixtures/corpus/manifest.js";

const ROOT = join(__dirname, "..", "..");

function sources(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? sources(`${dir}/${e.name}`)
      : e.name.endsWith(".ts") && !e.name.endsWith(".d.ts")
        ? [`${dir}/${e.name}`]
        : [],
  );
}

const code = (file: string): string =>
  readFileSync(join(ROOT, file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

/** What only the fact may do, and who else may name it. */
const ONLY_HERE: readonly { what: RegExp; allowed: readonly string[] }[] = [
  {
    // Read off the field: lowering writes it, the fact and its check read it.
    what: /\bsubjectField\b/,
    allowed: [
      "src/ir/contract/frontend-contract.ts",
      "src/ir/lower/lower-members.ts",
      "src/ir/plan/disclosures.ts",
      "src/ir/types/members.ts",
      "src/ir/validate/checks/read-observe-checks.ts",
    ],
  },
  {
    // An emitter asks for an entry's disclosures; the subject comes with them.
    what: /\bdataSubject\b/,
    allowed: ["src/ir/plan/disclosures.ts", "src/ir/validate/checks/read-observe-checks.ts"],
  },
  {
    // The join points of an entry are asked through `firesReads`.
    what: /ENTRY_KINDS\[[^\]]+\]\.reads\b|\{\s*reads\s*\}\s*=\s*ENTRY_KINDS/,
    allowed: ["src/ir/plan/disclosures.ts"],
  },
];

const offenders = (what: RegExp, allowed: readonly string[], files: readonly [string, string][]) =>
  files.filter(([f, text]) => what.test(text) && !allowed.includes(f)).map(([f]) => f);

/** Every masked field of `loom` tagged, so the fact follows what change C
 *  follows. */
function tagMasked(loom: EnrichedLoomModel): void {
  const tag = (fields: readonly FieldIR[] | undefined): void => {
    for (const f of fields ?? []) if (fieldMask(f)) f.sensitivity = ["masked"];
  };
  for (const ctx of allContexts(loom)) {
    for (const a of ctx.aggregates) {
      tag(a.fields);
      for (const p of a.parts) tag(p.fields);
    }
    for (const x of [...ctx.events, ...ctx.valueObjects]) tag(x.fields);
    for (const p of ctx.projections) tag(p.stateFields);
    for (const w of ctx.workflows) tag(w.stateFields);
  }
}

/** The served members `plan` redacts, dotted into contained parts. */
const redacted = (plan: WireMaskPlan | undefined, path = ""): string[] =>
  plan
    ? [
        ...plan.fields.map((f) => `${path}${f.name}`),
        ...plan.nested.flatMap((n) => redacted(n.plan, `${path}${n.name}.`)),
      ]
    : [];

describe("disclosure census", () => {
  it("one module says what is disclosed, and whose it is", () => {
    const files = sources("src")
      .filter((f) => !f.startsWith("src/language/generated/"))
      .map((f) => [relative(ROOT, join(ROOT, f)), code(f)] as [string, string]);
    expectReach("source files", files.length, 1500);
    for (const { what, allowed } of ONLY_HERE) {
      expect(offenders(what, allowed, files), String(what)).toEqual([]);
      const used = allowed.filter((f) => what.test(code(f)));
      expect(used, `allowed for ${what}, but no longer names it`).toEqual(allowed);
    }
  });

  it("bites on each", () => {
    const seeded = [
      "const s = f.subjectField;",
      "dataSubject(f, agg)",
      'if (ENTRY_KINDS[k].reads === "none") return;',
    ];
    seeded.forEach((text, i) => {
      const { what, allowed } = ONLY_HERE[i]!;
      expect(offenders(what, allowed, [["src/generator/x.ts", text]]), text).toHaveLength(1);
    });
  });

  it("every hidden field an answer carries is one the fact lists", {
    timeout: 240_000,
  }, async () => {
    const missed: string[] = [];
    let compared = 0;
    let joins = 0;
    let copies = 0;
    const expectListed = (where: string, want: readonly string[], got: ReadonlySet<string>) => {
      compared += want.length;
      for (const m of want) if (!got.has(m)) missed.push(`${where}: ${m}`);
    };
    for (const { id, backends } of CORPUS) {
      if (!backends.includes("node")) continue;
      const source = corpusSourceFor(id, "node");
      if (!source.includes("mask unless")) continue;
      const loom = await buildLoomModel(source);
      tagMasked(loom);
      for (const sys of loom.systems) {
        for (const deployable of sys.deployables) {
          const contexts: BoundedContextIR[] = allContexts(loom).filter((c) =>
            deployable.contextNames.includes(c.name),
          );
          for (const entry of entrySurface({
            deployable,
            contexts,
            sys: deployableView(sys, deployable),
          }).entries) {
            const served = entryDisclosures(entry, contexts);
            const where = `${id} ${entry.kind} ${JSON.stringify(entry.owner)}`;
            for (const point of entry.maskPoints) {
              const ctx = contexts.find((c) => c.name === point.context)!;
              if ((point.kind === "response" || point.kind === "history") && !point.through) {
                const agg = ctx.aggregates.find((a) => a.name === point.aggregate)!;
                if (agg.isAbstract) continue;
                const mine = served.find((s) => s.shape.name === agg.name);
                expectListed(
                  where,
                  redacted(responseMaskPlan(ctx.payloads, agg, agg.parts)),
                  new Set(mine?.fields.flatMap((f) => f.members)),
                );
              }
              const host = contexts.find((c) => c.name === point.through?.context);
              const p = host?.projections.find((x) => x.name === point.through?.projection);
              if (!host || !p || point.kind !== "projectionJoin") continue;
              for (const s of gatheredRead(p, host, { contexts })) {
                if (s.role !== "join" || s.aggregate.name !== point.aggregate) continue;
                const read = joinedMembers(p, s.alias!);
                const hidden = s.masks.filter(
                  (m) =>
                    read.some((r) => maskCovers(m, r)) &&
                    s.aggregate.fields.some((f) => f.name === m.name),
                );
                joins += hidden.length;
                const row = served.find((x) => x.shape.name === p.name);
                expectListed(
                  `${where} join ${s.aggregate.name}`,
                  hidden.map((m) => `${s.aggregate.name}.${m.name}`),
                  new Set(row?.fields.map((f) => `${f.owner}.${f.field}`)),
                );
              }
            }
          }
          for (const ctx of contexts) {
            const answered = maskedAnswers(ctx, contexts);
            copies += answered.length;
            expectListed(
              `${id} ${ctx.name} copies`,
              answered.map((a) => `${a.unit}<${a.via}`),
              new Set(
                copiedDisclosures(ctx, contexts).map((c) => `${c.unit}<${c.owner}.${c.field}`),
              ),
            );
          }
        }
      }
    }
    expect(missed).toEqual([]);
    expectReach("hidden fields compared", compared, 60);
    expectReach("masked members joined", joins, 1);
    // The corpus answers no masked value in clear: phase ⑦ refuses the model.
    expect(copies).toBe(0);
  });
});
