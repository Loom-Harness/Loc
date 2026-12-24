// `loom.sensitive-subject-missing`: every `sensitive(…)` says whose data the
// field is, wherever it stands, and the message never puts the easy answer
// first on a row that names somebody.

import { describe, expect, it } from "vitest";
import { diagText } from "../../_helpers/diagnostics.js";
import { parseString } from "../../_helpers/parse.js";

const CODE = "loom.sensitive-subject-missing";
const missing = async (members: string): Promise<string[]> => {
  const { doc } = await parseString(`system S {
  subdomain M {
    sensitivity { pii }
    context C has handlers {
      aggregate Patient has crud { name: string }
      aggregate Doctor has crud { name: string }
      ${members}
    }
  }
}`);
  return (doc.diagnostics ?? []).filter((d) => d.code === CODE).map(diagText);
};

describe("whose data a sensitive field is", () => {
  const holders: [string, (clause: string) => string][] = [
    ["an aggregate", (c) => `aggregate Visit has crud { note: string ${c} internal }`],
    [
      "a contained part",
      (c) =>
        `aggregate Visit has crud { contains lines: Line[]  entity Line { note: string ${c} internal } }`,
    ],
    ["a value object", (c) => `valueObject Contact { note: string ${c} }`],
    ["an event", (c) => `event Noted { note: string ${c} }`],
    ["a command", (c) => `command Note { note: string ${c} }`],
  ];
  it.each(holders)("must be written on %s", async (_, model) => {
    expect(await missing(model("sensitive(pii)"))).toHaveLength(1);
    expect(await missing(model("sensitive(pii) of this"))).toEqual([]);
  });

  it("offers the row's references before the row itself", async () => {
    const at = async (fields: string) =>
      (
        await missing(`aggregate Visit has crud { ${fields} note: string sensitive(pii) internal }`)
      )[0];
    const alone = await at("");
    expect(alone).toContain("`of this`");
    expect(alone).not.toContain("where the value is about");
    const one = await at("patient: Patient id ");
    expect(one!.indexOf("`of patient`")).toBeLessThan(one!.indexOf("`of this`"));
    expect(one!.indexOf("`of patient`")).toBeGreaterThan(0);
    expect(await at("patient: Patient id  doctor: Doctor id? ")).toContain(
      "`of patient` or `of doctor`",
    );
  });

  it("names a field that is a reference as its own subject", async () => {
    const [message] = await missing("event Noted { patient: Patient id sensitive(pii) }");
    expect(message).toContain("`of patient`");
  });

  it("never offers the tenant or the editor of the row, though an author may name them", async () => {
    const visit = (clause: string) => `aggregate Visit is tenantOwned, attributed has crud {
      seen: Doctor id managed
      patient: Patient id
      note: string sensitive(pii) ${clause} internal
    }`;
    const [message] = await missing(visit(""));
    expect(message).toContain("`of patient`");
    expect(message).not.toMatch(/tenantId|createdBy|updatedBy|seen/);
    expect(await missing(visit("of seen"))).toEqual([]);
  });

  it("offers a contained part the references of its aggregate", async () => {
    const [message] = await missing(`aggregate Visit has crud {
      patient: Patient id
      contains lines: Line[]
      entity Line { note: string sensitive(pii) internal }
    }`);
    expect(message).toContain("`of patient`");
  });
});
