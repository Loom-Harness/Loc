// `loom.reserved-event-field`: an event may not declare a field named `type`,
// the tag every emitted event carries its own name in.

import { describe, expect, it } from "vitest";
import { diagText } from "../_helpers/diagnostics.js";
import { parseString } from "../_helpers/parse.js";

const CODE = "loom.reserved-event-field";

const src = (field: string) => `
system S {
  context Orders {
    enum Kind { A, B }
    event Changed { ${field} }
  }
}`;

async function hits(field: string): Promise<string[]> {
  const { diagnostics } = await parseString(src(field));
  return diagnostics.filter((d) => d.code === CODE).map(diagText);
}

describe(CODE, () => {
  it("refuses a field named `type`, with a rename hint", async () => {
    const found = await hits("type: Kind");
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("`changedType`");
  });

  it("refuses a name of the keys a stored event's delivery keeps", async () => {
    const found = await hits("__origin: string?");
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("'__origin'");
  });

  it("accepts a field that only starts with `type`", async () => {
    expect(await hits("typeName: string, kind: Kind")).toEqual([]);
  });
});
