// `entryDisclosures`: which tagged fields each entry can disclose, under which
// shape, and whose data each is.  One case per way a tagged field reaches an
// answer, since a way the fact misses is a read nobody records.

import { beforeAll, describe, expect, it } from "vitest";
import { dataSubject, entryDisclosures } from "../../../src/ir/plan/disclosures.js";
import { type Entry, entrySurface } from "../../../src/ir/plan/entry-surface.js";
import {
  allContexts,
  type BoundedContextIR,
  type FieldIR,
  type TypeIR,
} from "../../../src/ir/types/loom-ir.js";
import { deployableView } from "../../../src/ir/util/tenancy-view.js";
import { buildLoomModel } from "../../_helpers/ir.js";

const M = "mask unless currentUser.role == medic";
const SOURCE = `
system Clinic {
  roles { medic }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Care {
    sensitivity { pii, phi }
    context Wards has handlers {
      valueObject Address { street: string sensitive(pii) of this  town: string }
      valueObject Allergy { drug: string sensitive(phi) of this  note: string sensitive(phi) of this internal }
      valueObject Chart { allergy: Allergy sensitive(pii) of this }
      aggregate Patient has crud {
        name: string sensitive(pii) of this ${M}
        home: Address ${M}
        chart: Chart ${M}
        kin: Contact ${M}
        report: Report sensitive(phi) of ward ${M}
        ward: Ward id
        derived greeting: string = "Dear " + name
        derived initial: string = exposed(name)
        operation admit() { emit Admitted { patient: id, reason: "x" } }
      }
      aggregate Doctor has crud { name: string }
      aggregate Ward has crud { label: string }
      valueObject Contact { person: Doctor id  phone: string sensitive(pii) of person }
      valueObject Report { body: string sensitive(pii) of this }
      aggregate Visit has crud {
        patient: Patient id
        doctor: Doctor id
        notes: string sensitive(phi) of patient ${M}
        remark: string sensitive(pii) of doctor ${M}
        fee: int sensitive(phi) of patient ${M}
        contains lines: Line[]
        entity Line { text: string sensitive(phi) of patient ${M} }
      }
      abstract aggregate Staff { badge: string }
      aggregate Nurse extends Staff has crud { phone: string sensitive(pii) of this ${M} }
      event Admitted { patient: Patient id, reason: string }
      event Issued { card: Card id, pin: string sensitive(pii) of this ${M}, sentTo: Address? ${M} }
      channel Mailbox { carries: Issued  delivery: queue  retention: work }
      workflow Mail { card: Card id  create(e: Issued) by e.card { } }
      aggregate Card persistedAs: eventLog {
        label: string
        create issue(label: string, pin: string) { emit Issued { card: id, pin: pin } }
        apply(e: Issued) { label := "x" }
      }
      projection VisitCard {
        doctorName: string  patientName: string?  shout: string?  open: string?
        from Visit as v
        join Patient as p on v.patient
        join Doctor as d on v.doctor
        select doctorName = d.name, patientName = p.name, shout = p.greeting, open = exposed(p.name)
      }
      projection PlainVisits {
        doctorName: string
        from Visit as v
        join Doctor as d on v.doctor
        select doctorName = d.name
      }
      projection Overview keyed by patient {
        patient: Patient id
        reason: string sensitive(phi) of patient ${M}
        on(e: Admitted) { reason := e.reason }
      }
      workflow Stay {
        patient: Patient id
        seen: int
        on(e: Admitted) by e.patient { seen := 1 }
      }
      query OverviewRows { }
      queryHandler OverviewRows(q: OverviewRows): Overview[] {
        let r = Overview.all()
        return r
      }
      query HowMany { }
      queryHandler HowMany(q: HowMany): int {
        let r = Overview.all()
        return r.count()
      }
    }
  }
  api A has routes(of: Care) {
    route GET "/overview-rows" send Wards.OverviewRows
    route GET "/how-many" send Wards.HowMany
  }
  storage pg { type: postgres }
  resource st { for: Wards, kind: state, use: pg }
  resource ev { for: Wards, kind: eventLog, use: pg }
  deployable d { platform: node  contexts: [Wards]  dataSources: [st, ev]  serves: A  port: 4000  auth: required }
}
language Domain {
  term Patient { plural: Patients }
  term Visit { plural: Visits }
  term Card { plural: Cards }
}`;

let entries: readonly Entry[];
let contexts: BoundedContextIR[];

beforeAll(async () => {
  const loom = await buildLoomModel(SOURCE);
  const sys = loom.systems[0]!;
  contexts = allContexts(loom);
  const deployable = sys.deployables[0]!;
  entries = entrySurface({ deployable, contexts, sys: deployableView(sys, deployable) }).entries;
}, 60_000);

/** `<Shape>: <Owner>.<field>[<members>]=<subject>` for each thing the route at
 *  `path` can disclose. */
function at(path: string, method = "get"): string[] {
  const entry = entries.filter(
    (e) =>
      e.trigger.via === "http" && e.trigger.path === `/api${path}` && e.trigger.method === method,
  );
  expect(entry.length, `no route ${method} ${path}`).toBeGreaterThan(0);
  return entryDisclosures(entry.at(-1)!, contexts).flatMap((s) =>
    s.fields.length === 0
      ? [`${s.shape.name}: nothing`]
      : s.fields.map((f) => {
          const who =
            f.subject &&
            (f.subject.kind === "row"
              ? "row"
              : `${f.subject.type}${f.subject.through ? ` via ${f.subject.through}` : ""}`);
          return `${s.shape.name}: ${f.owner}.${f.field}[${f.members}]=${who}${f.manyRows ? " many" : ""}`;
        }),
  );
}

describe("what an entry discloses", () => {
  it("a row's own field, what is derived from it, and inside a value object", () => {
    const patient = [
      "Patient: Patient.name[name,greeting,initial]=row",
      "Patient: Address.street[home]=row",
      "Patient: Chart.allergy[chart]=row",
      // Under a tag of its own, so a tagged holder does not stand for it.
      "Patient: Allergy.drug[chart]=row",
      // A value object names somebody by its own reference, unless the field that
      // holds it says otherwise.
      "Patient: Contact.phone[kin]=Doctor via kin",
      "Patient: Patient.report[report]=Ward",
      "Patient: Report.body[report]=Ward",
    ];
    expect(at("/patients/{id}")).toEqual(patient);
    expect(at("/patients")).toEqual(patient);
  });

  it("a contained part's, each naming the person its field says", () => {
    expect(at("/visits/{id}")).toEqual([
      "Visit: Visit.notes[notes]=Patient",
      "Visit: Visit.remark[remark]=Doctor",
      "Visit: Visit.fee[fee]=Patient",
      "Visit: Line.text[lines.text]=Patient",
    ]);
  });

  it("a join: the projection's row and the producer's, and only what it selects", () => {
    expect(at("/projections/visit_card")).toEqual([
      "VisitCard: Patient.name[patientName,shout,open]=row",
      "Visit: nothing",
      "Patient: Patient.name[patientName,shout,open]=row",
      "Doctor: nothing",
    ]);
    expect(at("/projections/plain_visits")).toEqual([
      "PlainVisits: nothing",
      "Visit: nothing",
      "Doctor: nothing",
    ]);
  });

  it("a folded projection's row, through its own route and an author's handler", () => {
    const row = ["Overview: Overview.reason[reason]=Patient"];
    expect(at("/projections/overview")).toEqual(row);
    expect(at("/overview-rows")).toEqual(row);
  });

  it("a stored event's field, on the stream of the row that raised it", () => {
    expect(at("/cards/{id}/events")).toEqual([
      "Card: Issued.pin[pin]=row",
      "Card: Address.street[sentTo]=row",
    ]);
  });

  it("a dead letter's, whichever event of the context it holds", () => {
    for (const path of ["/dead_letters/wards", "/dead_letters/wards/{id}"])
      expect(at(path)).toEqual([
        "DeadLetter: Issued.pin[pin]=row",
        "DeadLetter: Address.street[sentTo]=row",
      ]);
  });

  it("an abstract base's read, through each concrete it can answer", () => {
    expect(at("/staff")).toEqual(["Nurse: Nurse.phone[phone]=row"]);
  });

  it("a workflow's instance is a shape too, and a count answers no row", () => {
    expect(at("/workflows/stay/instances")).toEqual(["Stay: nothing"]);
    expect(at("/how-many")).toEqual([]);
  });

  it("a create answers an id, so it discloses nothing", () => {
    expect(at("/patients", "post")).toEqual([]);
  });
});

describe("whose data a field is", () => {
  const f = (name: string, type: TypeIR, more: Partial<FieldIR> = {}): FieldIR => ({
    name,
    type,
    optional: false,
    ...more,
  });
  const text: TypeIR = { kind: "primitive", name: "string" };
  const id = (targetName: string): TypeIR => ({ kind: "id", targetName });
  const notes = f("notes", text, { sensitivity: ["phi"] });

  it("is the row's own where it references no other", () => {
    expect(dataSubject(notes, { fields: [notes] })).toEqual({ kind: "row" });
  });

  it("is the row itself where no reference is named, whatever the row references", () => {
    expect(dataSubject(notes, { fields: [notes, f("ward", id("Ward"))] })).toEqual({ kind: "row" });
  });

  it("is the row the written field names, and nothing when it names no reference", () => {
    const of = (field: string) => ({ ...notes, subjectField: field });
    const fields = [f("patient", id("Patient")), f("ward", text)];
    expect(dataSubject(of("patient"), { fields })).toEqual({
      kind: "field",
      field: "patient",
      type: "Patient",
    });
    expect(dataSubject(of("ward"), { fields })).toBeUndefined();
    expect(dataSubject(of("nobody"), { fields })).toBeUndefined();
  });
});
