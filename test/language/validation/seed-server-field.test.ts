// A seed row on the domain path passes what `create` takes, so it cannot name a
// field the server owns.  A `raw` row writes the columns itself.

import { describe, expect, it } from "vitest";
import { parseString } from "../../_helpers/parse.js";

const codes = async (row: string, seed = "seed default") => {
  const { diagnostics } = await parseString(
    `system S { subdomain D { context C {
      aggregate A {
        name: string
        protected status: string = "new"
        internal note: string?
        stamped at: datetime
        stamp onCreate { at := now() }
      }
      ${seed} { A { name: "a", ${row} } }
    } } }`,
    { validate: true },
  );
  return diagnostics.filter((d) => d.severity === 1).map((d) => d.code);
};

describe("a seed row and the fields the server owns", () => {
  it.each(['status: "done"', 'note: "n"', "at: now()"])("does not set %s", async (field) => {
    expect(await codes(field)).toEqual(["loom.seed-server-field"]);
  });

  it("sets them as columns in a `raw` row", async () => {
    const id = 'id: "11111111-1111-1111-1111-111111111111"';
    expect(await codes(`${id}, status: "done", at: now()`, "seed old raw")).toEqual([]);
  });

  it("passes an event-sourced aggregate the parameters of its `create`", async () => {
    const { diagnostics } = await parseString(
      `system S { subdomain D { context C {
        event Opened { account: Account id, owner: string }
        aggregate Account persistedAs: eventLog {
          protected owner: string
          create open(owner: string) { emit Opened { account: id, owner: owner } }
          apply(e: Opened) { owner := e.owner }
        }
        seed default { Account { owner: "ann" } }
      } } }`,
      { validate: true },
    );
    expect(diagnostics.map((d) => d.code)).not.toContain("loom.seed-server-field");
  });
});
