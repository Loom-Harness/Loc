// `observe onRead | onDisclose`: where it may stand, what its body may read,
// what must be nameable before it can be recorded, and that every backend
// refuses it until one renders it.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import {
  declaredReadObservers,
  hasReadObservers,
  readObserversAt,
} from "../../../src/ir/plan/read-observers.js";
import {
  allContexts,
  type BoundedContextIR,
  type EnrichedBoundedContextIR,
} from "../../../src/ir/types/loom-ir.js";
import { mergeContexts } from "../../../src/ir/util/merge-contexts.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { diagText } from "../../_helpers/diagnostics.js";
import { parseString } from "../../_helpers/parse.js";
import { platformSource } from "../../fixtures/corpus/backends.js";

const MASK = "mask unless currentUser.role == medic";
const RECORD = `AuditEntry.create(kind: read, targetType: served.shape, targetId: served.id,
  action: command.name, commandId: command.id, fields: served.fields, at: now())`;

interface Parts {
  ctx?: string;
  visit?: string;
  notes?: string;
  members?: string;
  context?: string;
  platform?: string;
  tenancy?: boolean;
}

const model = (p: Parts = {}): string => `
system Clinic {
  roles { medic, auditor }
  user { id: string  role: string ${p.tenancy ? " tenantId: Org id" : ""} }
  auth { provider: keycloak  enforcement: opt }
  subdomain Care {
    ${p.tenancy ? "tenancy using Org  context Dir has handlers { aggregate Org { name: string } }" : ""}
    sensitivity { pii, phi }
    context Wards ${p.ctx ?? ""} has handlers {
      policy { read AuditEntry requires currentUser.role == auditor }
      aggregate Patient has crud { name: string }
      aggregate Doctor has crud { name: string }
      aggregate Visit ${p.visit ?? ""} has crud {
        patient: Patient id
        doctor: Doctor id
        notes: string ${p.notes ?? "sensitive(phi) of patient"} ${MASK}
        ${p.members ?? ""}
      }
      ${p.context ?? ""}
    }
  }
  api A has routes(of: Care)
  storage pg { type: postgres }
  resource st { for: Wards, kind: state, use: pg }
  ${p.tenancy ? "resource ds { for: Dir, kind: state, use: pg }" : ""}
  deployable d { platform: ${platformSource(p.platform ?? "node")}  contexts: [Wards${p.tenancy ? ", Dir" : ""}]  dataSources: [st${p.tenancy ? ", ds" : ""}]  serves: A  port: 4000  auth: required ${p.tenancy ? " tenant: user.tenantId" : ""} }
}
language Domain { term Patient { plural: Patients } term Doctor { plural: Doctors } term Visit { plural: Visits } }`;

/** Every error, `<code>` or `<code>: <message>`. */
async function errors(p: Parts): Promise<{ code: string; message: string }[]> {
  const parsed = await parseString(model(p));
  if (parsed.errors.length > 0)
    return parsed.doc
      .diagnostics!.filter((d) => d.severity === 1)
      .map((d) => ({ code: String(d.code ?? ""), message: diagText(d) }));
  return validateLoomModel(enrichLoomModel(lowerModel(parsed.model)))
    .filter((d) => d.severity === "error")
    .map((d) => ({ code: d.code ?? "", message: d.message }));
}
const codes = async (p: Parts): Promise<string[]> => (await errors(p)).map((e) => e.code);

async function wards(p: Parts): Promise<BoundedContextIR> {
  const { model: ast, errors: bad } = await parseString(model(p));
  expect(bad).toEqual([]);
  return allContexts(enrichLoomModel(lowerModel(ast)))[0]!;
}

describe("read observers", () => {
  it("a sound model is accepted", async () => {
    expect(await codes({ visit: "is readAudited" })).toEqual([]);
    expect(await codes({ ctx: "is disclosureAudited" })).toEqual([]);
    expect(await codes({ members: `observe onRead when served.id != "x" { ${RECORD} }` })).toEqual(
      [],
    );
    expect(await codes({ members: `observe onDisclose(phi) { ${RECORD} }` })).toEqual([]);
    expect(await codes({})).toEqual([]);
  });

  it("every frozen backend refuses one", async () => {
    for (const platform of ["dotnet", "java", "python", "elixir"])
      expect(await codes({ visit: "is readAudited", platform }), platform).toContain(
        "loom.target-frozen-unsupported",
      );
  });

  it("a response's join points stand apart from a save's", async () => {
    expect(await codes({ members: `observe onRead, onUpdate { ${RECORD} }` })).toContain(
      "loom.observe-mixed-join-points",
    );
    for (const on of ["onRead(phi)", "onRead, onDisclose(phi)", "onUpdate(phi)"])
      expect(await codes({ members: `observe ${on} { ${RECORD} }` }), on).toContain(
        "loom.observe-tags-misplaced",
      );
    expect(await codes({ members: `observe onDisclose(cred) { ${RECORD} }` })).toContain(
      "loom.sensitive-tag-unknown",
    );
  });

  it("a body reads the served row and no other", async () => {
    const reading = (expr: string, on = "onRead") =>
      codes({ members: `observe ${on} when ${expr} { ${RECORD} }` });
    for (const e of [`this.notes == "x"`, `notes == "x"`, `persisted.notes == "x"`])
      expect(await reading(e), e).not.toEqual([]);
    expect(await reading(`served.subjectId == "x"`)).toContain("loom.observe-read-body");
    expect(await reading(`served.subjectId == "x"`, "onDisclose")).toEqual([]);
  });

  it("a body appends only where any observer may", async () => {
    expect(await codes({ members: `observe onRead { Doctor.create(name: "x") }` })).toContain(
      "loom.observe-body-effect",
    );
  });
});

describe("whose data was disclosed", () => {
  it("names a reference of the row, observed or not", async () => {
    for (const f of ["notes", "nobody"])
      expect(await codes({ notes: `sensitive(phi) of ${f}` }), f).toContain(
        "loom.disclosure-subject-field",
      );
  });
});

describe("a disclosure no record can name", () => {
  const UNNAMED = "loom.disclosure-unnamed";
  const ctx = "is disclosureAudited";

  it("a column of a grouped projection, the grouping key included", async () => {
    const over = (query: string) => `projection P { k: string?  n: int  from Visit as v ${query} }`;
    const key = over("group by v.notes select k = v.notes, n = count()");
    const total = over("select k = max(exposed(v.notes)), n = count()");
    for (const context of [key, total]) {
      const found = (await errors({ ctx, context })).filter((e) => e.code === UNNAMED);
      expect(found.map((e) => e.message.split(" answers ")[0])).toEqual(["Projection P"]);
      expect(await codes({ context })).not.toContain(UNNAMED);
    }
  });

  it("a part answered by itself, when it does not hold whom or what it is about", async () => {
    const alone = async (part: string, returns = "NoteLine", visit = ctx) =>
      (
        await errors({
          ctx: visit,
          members: `entity NoteLine { ${part} }  contains lines: NoteLine[]`,
          context: `query Lines { v: Visit id }  queryHandler Lines(q: Lines): ${returns}Response[] {
            let o = Visit.get(q.v)
            return ${returns === "NoteLine" ? "o.lines" : "o.lines.first().bits"}
          }`,
        })
      )
        .filter((e) => e.code === UNNAMED)
        .map((e) => e.message);
    const ofVisit = `text: string sensitive(phi) of patient ${MASK}`;
    const [message] = await alone(ofVisit);
    expect(message).toMatch(/Answer the Visit, or put the reference its `of` names on NoteLine/);
    // The part holds the reference, or is about the row it belongs to.
    expect(await alone(`about: Patient id  text: string sensitive(phi) of about ${MASK}`)).toEqual(
      [],
    );
    expect(await alone(`text: string sensitive(phi) of this ${MASK}`)).toEqual([]);
    // Nobody records the reads.
    expect(await alone(ofVisit, "NoteLine", "")).toEqual([]);
    // A part inside a part cannot name the visit.
    const nested = "contains bits: Bit[] }  entity Bit { mark: string";
    expect((await alone(nested, "Bit", "is readAudited"))[0]).toMatch(/the Visit it is inside/);
    // Nor can one the visit holds too: its row does not say which of them it is in.
    const both = "contains bits: Bit[] }  contains loose: Bit[]  entity Bit { mark: string";
    expect((await alone(both, "Bit", "is readAudited"))[0]).toMatch(/the Visit it is inside/);
  });

  it("a part answered by itself, off a row read across tenants", async () => {
    const TENANT = /does not say which tenant it belongs to/;
    const lines = (visit: string, returns: string, body: string) => `
      aggregate Job is tenantOwned, ${visit} {
        code: string
        entity Stage { text: string }
        contains stages: Stage[]
      }
      criterion Coded(wanted: string) of Job = code == wanted
      query StagesOf { wanted: string }
      queryHandler StagesOf(q: StagesOf): ${returns} { ${body} }`;
    const refused = async (visit: string, returns: string, body: string) =>
      (await errors({ tenancy: true, context: lines(visit, returns, body) })).filter(
        (e) => e.code === UNNAMED && TENANT.test(e.message),
      ).length;
    const read = (ignoring: string, answer: string) => `
      let found = Job.find(Coded(q.wanted)) ${ignoring}
      if let j = found { return ${answer} } else { notFound }`;
    const across = "ignoring tenantOwned";
    expect(await refused("readAudited", "StageResponse[]", read(across, "j.stages"))).toBe(1);
    expect(await refused("readAudited", "StageResponse[]", read("ignoring *", "j.stages"))).toBe(1);
    // The aggregate says whose it is; the caller's own tenant's part is his own;
    // nobody records the reads.
    expect(await refused("readAudited", "Job", read(across, "j"))).toBe(0);
    expect(await refused("readAudited", "StageResponse[]", read("", "j.stages"))).toBe(0);
    expect(await refused("timestamped", "StageResponse[]", read(across, "j.stages"))).toBe(0);
  });

  it("a hand-written row of a query-time projection, which has no key", async () => {
    const answered = async (ctx: string, projection: string) =>
      (
        await errors({
          ctx,
          context: `${projection}
            query Written { ward: string }
            queryHandler Written(q: Written): P[] extern;`,
        })
      )
        .filter((e) => e.code === UNNAMED)
        .map((e) => e.message.split(",")[0]);
    const gathered =
      "projection P { doctor: string?  from Visit as v join Doctor as d on v.doctor select doctor = d.name }";
    const folded =
      "event Came { visit: Visit id }  projection P key: visit { visit: Visit id  n: int  on(e: Came) { n := 1 } }";
    expect(await answered("is readAudited", gathered)).toEqual([
      "Written is hand-written and answers a row of P",
    ]);
    expect(await answered("is readAudited", folded)).toEqual([]);
    expect(await answered("", gathered)).toEqual([]);
  });

  it("a dead letter's payload copied into an answer, not the letter itself", async () => {
    const parked = (answer: string, text = `sensitive(phi) of this ${MASK}`) => `
      event Rung { visit: Visit id, text: string ${text} }
      channel Bells { carries: Rung  delivery: queue  retention: work }
      workflow Bell { visitId: Visit id  create(e: Rung) by e.visit { } }
      policy { read DeadLetter requires currentUser.role == auditor }
      query Stuck { id: DeadLetter id }
      ${answer}`;
    const row =
      "queryHandler Stuck(q: Stuck): DeadLetter { let r = DeadLetter.get(q.id)  return r }";
    const copy =
      "queryHandler Stuck(q: Stuck): json { let r = DeadLetter.get(q.id)  return r.payload }";
    const on = { ctx: "is disclosureAudited" };
    expect(await codes({ ...on, context: parked(row) })).toEqual([]);
    expect(await codes({ ...on, context: parked(copy) })).toEqual([UNNAMED]);
    expect(await codes({ ...on, context: parked(copy, "") })).toEqual([]);
    expect(await codes({ context: parked(copy) })).toEqual([]);
  });

  it("a copy in a handler's answer, exposed or behind the mask's own gate", async () => {
    const handler = (gate: string, value: string) => `
      response Note { text: string }
      query NoteOf { id: Visit id }
      queryHandler NoteOf(q: NoteOf): Note ${gate} {
        let v = Visits.get(q.id)
        return Note { text: ${value} }
      }`;
    const copies: [string, string][] = [
      ["", "exposed(v.notes)"],
      ["requires currentUser.role == medic", "v.notes"],
    ];
    for (const [gate, value] of copies) {
      expect(await codes({ ctx, context: handler(gate, value) }), value).toContain(UNNAMED);
      expect(await codes({ context: handler(gate, value) }), value).toEqual([]);
    }
  });
});

describe("which observers a served row meets", () => {
  const count = async (p: Parts, name: string, event: "read" | "disclose", kind = "aggregate") =>
    readObserversAt(await wards(p), { kind: kind as "aggregate", name }, event).length;

  it("the context's reach every shape, an aggregate's only its own rows", async () => {
    const ctx = { ctx: "is disclosureAudited" };
    expect(await count(ctx, "Patient", "disclose")).toBe(1);
    expect(await count(ctx, "Anything", "disclose", "projection")).toBe(1);
    expect(await count(ctx, "Anything", "disclose", "workflow")).toBe(1);
    const own = { visit: "is readAudited" };
    expect(await count(own, "Visit", "read")).toBe(1);
    expect(await count(own, "Patient", "read")).toBe(0);
  });

  it("a concrete aggregate takes its abstract base's", async () => {
    const context = `
      abstract aggregate Staff is readAudited { badge: string }
      aggregate Nurse extends Staff has crud { ward: string }`;
    expect(await count({ context }, "Nurse", "read")).toBe(1);
    expect(await count({ context }, "Nurse", "disclose")).toBe(1);
  });

  it("the same observer from both levels runs once", async () => {
    const both = { ctx: "is disclosureAudited", visit: "is readAudited" };
    expect(await count(both, "Visit", "disclose")).toBe(1);
    expect(await count(both, "Visit", "read")).toBe(1);
  });

  // The merge drops a context's observers, so an answer off it would be "none".
  it("a merge of contexts is refused, even of one, and however it is passed on", async () => {
    const one = (await wards({ ctx: "is disclosureAudited" })) as EnrichedBoundedContextIR;
    const shape = { kind: "aggregate", name: "Visit" } as const;
    expect(readObserversAt(one, shape, "disclose")).toHaveLength(1);
    const merged = mergeContexts([one]);
    // @ts-expect-error a merged context is no declaring context
    expect(() => readObserversAt(merged, shape, "disclose")).toThrow(/asked of a merge of/);
    const renamed: EnrichedBoundedContextIR = { ...merged, name: "App" };
    expect(() => readObserversAt(renamed, shape, "disclose")).toThrow(/asked of a merge of/);
    expect(() => declaredReadObservers(renamed)).toThrow(/asked of a merge of/);
    expect(() => hasReadObservers(renamed)).toThrow(/asked of a merge of/);
  });

  it("a built-in store fires none, so reading the trail adds nothing to it", async () => {
    expect(await count({ ctx: "is readAudited" }, "AuditEntry", "read")).toBe(0);
  });
});
