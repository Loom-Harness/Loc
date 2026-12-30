// The well-formedness check of a projection reads its source by context and name: a
// namesake in a third context, without the function a select calls, says nothing of it.

import { describe, expect, it } from "vitest";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { parseValid } from "../_helpers/parse.js";

const GATES = "context Gates { aggregate Badge is optimisticallyConcurrent { code: int } }";

const model = (first: string, last: string): string => `system S {
  subdomain Office {
    ${first}
    context Rooms has handlers {
      aggregate Badge is optimisticallyConcurrent, has crud { code: int  function fee(): int = code + 1 }
    }
    context Lockers has handlers {
      projection Fees { fee: int  from Rooms.Badge as e  select fee = e.fee() }
    }
    ${last}
  }
}
language Domain { term Badge { plural: Badges } term Fees { plural: Feeses } }`;

describe("a projection over another context's aggregate", () => {
  it.each([
    ["alone", "", ""],
    ["with a namesake first", GATES, ""],
    ["with a namesake last", "", GATES],
  ])("may call its function, %s", async (_, first, last) => {
    expect(lowerModel(await parseValid(model(first, last))).loweringViolations ?? []).toEqual([]);
  });
});
