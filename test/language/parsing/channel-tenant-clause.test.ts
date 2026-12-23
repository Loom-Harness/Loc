import { describe, expect, it } from "vitest";
import { parseString } from "../../_helpers/parse.js";

// A `tenant:` clause in a `channel` block.  A channel is a topic and names no
// tenant; without the rewrite the parser reports a missing brace or a keyword
// to rename, neither of which names the fix
// (`src/language/channel-tenant-clause.ts`).

async function onlyError(src: string): Promise<string> {
  const { errors } = await parseString(src);
  expect(errors, "exactly one parse diagnostic").toHaveLength(1);
  return errors[0]!;
}

const ctx = (body: string) => `context C {\n  event Placed { n: int }\n  ${body}\n}`;

describe("a `tenant:` clause in a channel says a channel names no tenant", () => {
  it("after `carries:`", async () => {
    const err = await onlyError(
      ctx(`channel Orders { carries: Placed  tenant: user.tenantId  retention: ephemeral }`),
    );
    expect(err).toBe(
      "3:37 `channel Orders` takes no 'tenant' clause — a channel is a topic and names no tenant: " +
        "an event's org comes from the frame that emits it.  To emit into another org, write " +
        "`with organizationContext.org = x { emit … }`.",
    );
  });

  it("as the first clause", async () => {
    const err = await onlyError(
      ctx(`channel Orders { tenant: acme, carries: Placed, retention: ephemeral }`),
    );
    expect(err).toContain("`channel Orders` takes no 'tenant' clause");
  });

  it("the channel without it parses", async () => {
    const { errors } = await parseString(
      ctx(`channel Orders { carries: Placed  retention: ephemeral }`),
    );
    expect(errors).toEqual([]);
  });

  it("a `tenant:` key outside a channel keeps the other rewrites' text", async () => {
    const err = await onlyError(`system S {\n  storage files { type: s3, tenant: "x" }\n}`);
    expect(err).toContain("'tenant' is not a clause of `storage files`");
  });
});
