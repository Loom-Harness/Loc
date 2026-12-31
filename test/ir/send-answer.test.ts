// A sent query answers an aggregate as its response record, so a body may read what
// the response carries and nothing the aggregate alone has
// (`loom.query-answer-misuse`).  What a read of a carried field answers at run time
// is `test/fixtures/corpus/query-send.ddd`.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/index.js";

const sys = (body: string): string => `
system Clinic {
  subdomain Care { context Visits has handlers {
    aggregate Visit has crud {
      ward: string
      internal hidden: string = ""
      contains notes: Remark[]
      entity Remark { text: string  internal draft: string }
      derived loud: string = ward + "!"
      function describe(): string = ward
    }
    aggregate Note has crud { text: string }
    domainService Rules {
      operation isWest(v: Visit): bool { return v.ward == "west" }
      operation isLong(ward: string): bool { return ward.length > 3 }
    }
    criterion Every of Visit = true
    query VisitOf { visit: Visit id }
    queryHandler VisitOfHandler(q: VisitOf): Visit { let v = Visit.get(q.visit)  return v }
    query Visits { least: int }
    queryHandler VisitsHandler(q: Visits): Visit[] { let v = Visit.all(Every)  return v }
    workflow Greeter {
      create(visit: Visit id) {
        let one = send VisitOf { visit: visit }
        let all = send Visits { least: 1 }
        ${body}
      }
    }
  } }
  api A has routes(of: Care)
  storage pg { type: postgres }
  resource st { for: Visits, kind: state, use: pg }
  deployable d { platform: node contexts: [Visits] resources: [st] serves: A port: 3000 }
}
`;

async function errors(body: string): Promise<(string | undefined)[]> {
  return validateLoomModel(await buildLoomModel(sys(body)))
    .filter((d) => d.severity === "error")
    .map((d) => d.code);
}

describe("loom.query-answer-misuse", () => {
  it.each([
    ["a field the response leaves out", "send CreateNote { text: one.hidden }"],
    ["the same through another binding", "let o = one  send CreateNote { text: o.hidden }"],
    ["a function of the aggregate", "send CreateNote { text: one.describe() }"],
    [
      "a domain service over the aggregate",
      'if Rules.isWest(one) { send CreateNote { text: "x" } }',
    ],
    [
      "a hidden field of a row",
      'if all.any(v => v.hidden == "x") { send CreateNote { text: "x" } }',
    ],
    [
      "a hidden field of a contained part",
      'if one.notes.any(n => n.draft == "x") { send CreateNote { text: "x" } }',
    ],
  ])("refuses %s", async (_what, body) => {
    expect(await errors(body)).toEqual(["loom.query-answer-misuse"]);
  });

  it.each([
    ["the fields it carries", "send CreateNote { text: one.ward + one.loud }"],
    ["its id", 'if one.id == visit { send CreateNote { text: "x" } }'],
    ["a field passed to a service", 'if Rules.isLong(one.ward) { send CreateNote { text: "x" } }'],
    [
      "the rows and parts it carries",
      'if all.count() > 1 and one.notes.any(n => n.text == "x") { send CreateNote { text: "x" } }',
    ],
  ])("accepts %s", async (_what, body) => {
    expect(await errors(body)).toEqual([]);
  });
});
