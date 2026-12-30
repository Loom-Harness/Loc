// A dead letter's `payload` is redacted as the row is read, and the database
// compares it as stored: a read that filters or sorts by it is refused where an
// event has a field some reader may not see.  A refused model emits nothing, so
// no booted tier can carry these.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { toLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const model = (members: string, mask: string, word: string) => `system S {
  roles { operator }
  user { id: string  role: string }
  user Bot { role: operator }
  auth { provider: keycloak  enforcement: opt }
  subdomain Ops { context Halls has handlers {
    event Rung { note: Note id, ${word} pin: string ${mask} }
    channel Bells { carries: Rung  delivery: queue  retention: work }
    aggregate Note has crud { text: string }
    ${members}
  } }
  storage pg { type: postgres }
  resource st { for: Halls, kind: state, use: pg }
  deployable d { platform: node contexts: [Halls] resources: [st] serves: none port: 4000 auth: required }
}`;

const refusals = (members: string, mask = "mask unless currentUser.role == operator", word = "") =>
  refusalsOf(model(members, mask, word));

async function refusalsOf(source: string) {
  const { model: ast, errors } = await parseString(source);
  expect(errors).toEqual([]);
  return validateLoomModel(await toLoomModel(ast)).flatMap((d) =>
    d.severity === "error" ? [`${d.code} ${d.source}: ${d.message}`] : [],
  );
}

const FILTER = "criterion Below(x: json) of DeadLetter = payload == x";
const SORT = `criterion Tried() of DeadLetter = attempts > 0
  retrieval Parked() of DeadLetter { where Tried()  sort: [payload asc] }`;

describe("a read that compares a dead letter's payload", () => {
  it.each([
    ["filters", FILTER, "Below"],
    ["sorts", SORT, "Parked"],
  ])("is refused when it %s and an event has a masked field", async (_, members, unit) => {
    const hits = await refusals(members);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toContain(
      `loom.mask-flow Halls/${unit}: '${unit}' filters or sorts dead letters`,
    );
    expect(hits[0]).toContain("'Rung.pin'");
  });

  it.each(["internal", "secret"])("is refused over an `%s` field", async (access) => {
    expect(await refusals(FILTER, "", access)).toHaveLength(1);
  });

  it("is admitted when every reader may see the whole event", async () => {
    expect(await refusals(`${FILTER} ${SORT}`, "")).toEqual([]);
  });

  it.each([
    ["filters", FILTER],
    [
      "stores",
      `aggregate Copy has crud { c: json }  command Take { id: DeadLetter id }
     commandHandler Take(c: Take) { let l = DeadLetter.get(c.id)  let x = Copy.create(c: l.payload) }`,
    ],
  ])("is refused when it %s a hidden field of an event heard from another context", async (_, members) => {
    const heard = `${members}
    policy { read DeadLetter requires currentUser.role == operator }
    workflow Ring { ringId: Note id  create(e: Doors.Opened) by e.door { } }`;
    const doors = (mask: string) => `context Doors has handlers {
    published event Opened { door: Halls.Note id, code: string ${mask} }
  }
  context Halls`;
    const of = (mask: string) =>
      model(heard, "", "")
        .replace("context Halls", doors(mask))
        .replace("channel Bells { carries: Rung  delivery: queue  retention: work }", "")
        .replace("contexts: [Halls]", "contexts: [Halls, Doors]");
    expect(await refusalsOf(of(""))).toEqual([]);
    const hits = await refusalsOf(of("mask unless currentUser.role == operator"));
    expect(hits).toHaveLength(1);
    expect(hits[0]).toContain("'Doors.Opened.code'");
  });

  it("is no matter for the other columns", async () => {
    expect(await refusals("criterion Of(t: string) of DeadLetter = type == t")).toEqual([]);
  });
});

// The read has redacted the payload for the principal it ran as.  Anybody else who
// is handed a copy would see what that principal saw.
describe("a dead letter's payload handed on", () => {
  const letter = "let l = DeadLetter.get(c.id)";
  const command = (body: string, answers = "") =>
    `error Bad { p: json }  command Take { id: DeadLetter id }
     commandHandler Take(c: Take)${answers} { ${body} }`;
  const store = `aggregate Copy has crud { c: json }  ${command(`${letter}  let x = Copy.create(c: l.payload)`)}`;
  // Bot may read dead letters, so the mask is the one refusal.
  const other = `policy { read DeadLetter requires currentUser.role == operator }
     ${command(
       `with currentUser = Bot { ${letter}  fail Bad { p: l.payload } }  return 1`,
       ": int or Bad",
     )}`;

  it.each([
    ["stored", store],
    ["answered out of another principal's block", other],
  ])("is refused when it is %s and an event has a masked field", async (_, members) => {
    const hits = await refusals(members);
    expect(hits.map((h) => h.split(":")[0])).toEqual(["loom.mask-flow Halls/Take"]);
    expect(hits[0]).toContain("'Rung.pin'");
  });

  it("is admitted when nothing is hidden, and for the caller the read redacted it for", async () => {
    expect(await refusals(store, "")).toEqual([]);
    expect(await refusals(command(`${letter}  return l.payload`, ": json"))).toEqual([]);
  });
});

describe("a `policy` line on `DeadLetter` in a context that only listens", () => {
  const listening = (channel: string) =>
    model(
      `policy { read DeadLetter requires currentUser.role == operator }
    workflow Ring { ringId: Note id  create(e: Rung) by e.note { } }`,
      "",
      "",
    ).replace("channel Bells { carries: Rung  delivery: queue  retention: work }", channel);

  it("gives the context its letters", async () => {
    expect(await refusalsOf(listening(""))).toEqual([]);
  });

  it("is refused where every event it hears is lost on failure", async () => {
    const lossy = "channel Bells { carries: Rung  delivery: queue  retention: ephemeral }";
    const hits = await refusalsOf(listening(lossy));
    expect(hits).toHaveLength(1);
    expect(hits[0]).toContain("loom.policy-unknown-aggregate");
    expect(hits[0]).toContain("no delivery of 'Halls' can become a dead letter");
  });
});

describe("a heard event's tagged field in a payload handed out", () => {
  it("is refused as one of the context's own event is, where nobody could record it", async () => {
    const source = model(
      `response Out { p: json }  query Q { id: DeadLetter id }
    policy { read DeadLetter requires currentUser.role == operator }
    queryHandler QH(q: Q): Out { let r = DeadLetter.get(q.id)  return Out { p: r.payload } }
    workflow Ring { ringId: Note id  create(e: Doors.Opened) by e.door { } }`,
      "",
      "",
    )
      .replace("channel Bells { carries: Rung  delivery: queue  retention: work }", "")
      .replace(
        "context Halls has",
        `context Doors has handlers {
    published event Opened { door: Halls.Note id, name: string sensitive(pii) }
  }
  context Halls is disclosureAudited has`,
      )
      .replace("contexts: [Halls]", "contexts: [Halls, Doors]");
    const hits = await refusalsOf(source);
    expect(hits.map((h) => h.split(" ")[0])).toContain("loom.disclosure-unnamed");
    expect(hits.join()).not.toContain("loom.ir-internal");
  });
});
