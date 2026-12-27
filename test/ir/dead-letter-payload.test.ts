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
  subdomain Ops { context Halls has handlers {
    event Rung { note: Note id, ${word} pin: string ${mask} }
    channel Bells { carries: Rung  delivery: queue  retention: work }
    aggregate Note has crud { text: string }
    ${members}
  } }
  storage pg { type: postgres }
  resource st { for: Halls, kind: state, use: pg }
  deployable d { platform: node contexts: [Halls] dataSources: [st] serves: none port: 4000 auth: required }
}`;

async function refusals(
  members: string,
  mask = "mask unless currentUser.role == operator",
  word = "",
) {
  const { model: ast, errors } = await parseString(model(members, mask, word));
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

  it("is no matter for the other columns", async () => {
    expect(await refusals("criterion Of(t: string) of DeadLetter = type == t")).toEqual([]);
  });
});
