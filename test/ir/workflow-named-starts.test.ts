// Every command `create` of a workflow is a route (`commandStarts`), so the
// rules a route's body answers to hold for a named create beside the workflow's
// own start as for the start itself.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { allContexts } from "../../src/ir/types/loom-ir.js";
import { commandStarts, workflowRunPath } from "../../src/ir/util/workflow-command-route.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/index.js";

const src = (members: string, platform = "node"): string => `
system S {
  subdomain D { context Bank has handlers {
    error Low { left: int }
    aggregate Account has crud { number: string  balance: int }
    event Opened { account: Account id }
    workflow w {
      ref: Account id
      ${members}
    }
  } }
  api Api has routes(of: D) { httpStatus Low -> 409 }
  storage pg { type: postgres }
  resource st { for: Bank, kind: state, use: pg }
  deployable d { platform: ${platform} contexts: [Bank] resources: [st] serves: Api port: 4000 }
}`;

const OWN = "create(ref: Account id) { let a = Account.get(ref) }";

async function errors(members: string, platform?: string): Promise<string[]> {
  const { model } = await parseString(src(members, platform), { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.severity === "error")
    .map((d) => d.code ?? "");
}

async function paths(members: string): Promise<string[]> {
  const { model } = await parseString(src(members), { validate: false });
  return commandStarts(allContexts(lowerModel(model))[0]!.workflows[0]!).map((s) =>
    workflowRunPath(s.wf),
  );
}

describe("named workflow starts", () => {
  it("routes the workflow's own start, then each named command create", async () => {
    expect(
      await paths(`${OWN}
        create reOpen(ref: Account id) { let a = Account.get(ref) }
        create onOpen(e: Opened) by e.account { let a = Account.get(e.account) }`),
    ).toEqual(["/workflows/w", "/workflows/w/re_open"]);
  });

  it("does not route the same create twice when it is the only one", async () => {
    expect(await paths("create raise(ref: Account id) { let a = Account.get(ref) }")).toEqual([
      "/workflows/w/raise",
    ]);
  });

  it("routes a named create beside an event starter", async () => {
    expect(
      await paths(`create(e: Opened) by e.account { let a = Account.get(e.account) }
        create poke(ref: Account id) { let a = Account.get(ref) }`),
    ).toEqual(["/workflows/w/poke"]);
  });

  it("requires every case of a returned `match` in a named create to answer", async () => {
    const take = (tail: string): string => `${OWN}
        create take(ref: Account id, n: int): int or string or Low {
          return match { n > 9 => "many", n > 5 => n${tail} }
        }`;
    expect(await errors(take(""))).toContain("loom.union-return-match-nonexhaustive");
    expect(await errors(take(", else => 1"))).not.toContain(
      "loom.union-return-match-nonexhaustive",
    );
  });

  it("requires the correlation key when a named create writes state", async () => {
    expect(
      await errors(`n: int
        ${OWN}
        create bump(other: Account id) { n := 1 }`),
    ).toContain("loom.workflow-create-correlation-unsupplied");
  });

  it("requires a named create of an event-sourced workflow to name its stream", async () => {
    const tally = (key: string): string =>
      src(OWN).replace(
        "workflow w {",
        `event Counted { account: Account id, n: int }
    workflow t persistedAs: eventLog {
      ref: Account id
      n: int = 0
      create(ref: Account id) { emit Counted { account: ref, n: 1 } }
      create more(${key}: Account id) { emit Counted { account: ${key}, n: 2 } }
      apply(c: Counted) { n := n + c.n }
    }
    workflow w {`,
      );
    const codes = async (source: string): Promise<(string | undefined)[]> => {
      const { model } = await parseString(source, { validate: false });
      return validateLoomModel(enrichLoomModel(lowerModel(model)))
        .filter((d) => d.severity === "error")
        .map((d) => d.code);
    };
    expect(await codes(tally("other"))).toEqual(["loom.workflow-create-correlation-unsupplied"]);
    expect(await codes(tally("ref"))).toEqual([]);
  });

  it("is refused on a frozen backend, and only the further start", async () => {
    const extra = `${OWN}
      create again(ref: Account id) { let a = Account.get(ref) }`;
    expect(await errors(extra, "python")).toContain("loom.target-frozen-unsupported");
    expect(await errors(extra)).toEqual([]);
    expect(await errors(OWN, "python")).toEqual([]);
  });
});
