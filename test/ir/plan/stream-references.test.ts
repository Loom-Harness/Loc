// Which references of an event-sourced aggregate its save checks (`streamHolders`,
// `unprobedInStream`), and which a deployable is refused for.  What the check answers is
// the corpus fixtures' `stream-references` and `stream-references-by-level`.

import { describe, expect, it } from "vitest";
import { sharesDatabase } from "../../../src/ir/plan/gathered-read.js";
import { streamHolders } from "../../../src/ir/plan/ref-scope.js";
import type { ResourceIR } from "../../../src/ir/types/loom-ir.js";
import { contextDatabase } from "../../../src/ir/util/databases.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { buildLoomModel, enrichedContexts } from "../../_helpers/ir.js";

interface Shape {
  platform?: string;
  /** The deployable's contexts. */
  hosts?: string;
  /** More members of `Deal`. */
  more?: string;
  /** More fields of the event `Opened`. */
  held?: string;
  /** The type of its `party`. */
  party?: string;
}

const source = ({
  platform = "node",
  hosts = "Main, Crm",
  more = "",
  held = "",
  party = "Party id",
}: Shape): string => `
system R {
  user { id: string  tenantId: Org id }
  auth { provider: keycloak  enforcement: denyByDefault }
  subdomain Core {
    tenancy using Org
    context Main has handlers {
      aggregate Org has crud { name: string }
      aggregate Party is tenantOwned has crud { name: string }
      valueObject Loose { party: Party id unchecked }
      event Opened is tenantOwned { deal: Deal id  party: ${party}  ${held} }
      aggregate Deal persistedAs: eventLog is tenantOwned {
        n: int
        create open(party: ${party}) { emit Opened { deal: id, party: party${held ? ", loose: null" : ""} } }
        apply(e: Opened) { n := 1 }
        ${more}
      }
    }
    context Crm has handlers {
      aggregate Client is tenantOwned has crud { name: string }
      aggregate Article is optimisticallyConcurrent { name: string }
    }
  }
  api MainApi has routes(of: Core)
  storage pg { type: postgres }
  resource st { for: Main, kind: state, use: pg }
  resource lg { for: Main, kind: eventLog, use: pg }
  resource cs { for: Crm, kind: state, use: pg }
  deployable d { platform: ${platform}, contexts: [${hosts}], resources: [st, lg${hosts.includes("Crm") ? ", cs" : ""}], serves: MainApi, port: 3000, auth: required tenant: user.tenantId }
}
`;

const REFUSED = /cannot check at write time/;

async function found(shape: Shape): Promise<{ code: string | undefined; message: string }[]> {
  return validateLoomModel(await buildLoomModel(source(shape)))
    .filter((d) => REFUSED.test(d.message) || d.code === "loom.tenancy-ref-unresolvable")
    .map((d) => ({ code: d.code, message: d.message }));
}

describe("references of an event-sourced aggregate", () => {
  it("counts an event's references, less the aggregate's own id", async () => {
    const of = async (more: string): Promise<unknown> => {
      const ctx = enrichedContexts(await buildLoomModel(source({ more }))).find(
        (c) => c.name === "Main",
      )!;
      const deal = ctx.aggregates.find((a) => a.name === "Deal")!;
      return streamHolders(deal, ctx).map((e) => [e.name, e.fields.map((f) => f.name)]);
    };
    const own = await of("");
    expect(own).toEqual([["Opened", expect.not.arrayContaining(["deal"])]]);
    // A second `emit` that gives the field another row's id makes it a reference.
    const other = "operation move(to: Deal id, p: Party id) { emit Opened { deal: to, party: p } }";
    expect(await of(other)).toEqual([["Opened", expect.arrayContaining(["deal", "party"])]]);
  });

  it("is checked on node, whether or not a state field keeps the reference", async () => {
    expect(await found({})).toEqual([]);
    expect(await found({ more: "lead: Party id?" })).toEqual([]);
  });

  it("stores a reference to shared data as given, in another context as in its own", async () => {
    const part = "contains lines: Line[]  entity Line { item: Crm.Article id }";
    expect(await found({ more: part })).toEqual([]);
    expect(await found({ more: "lead: Crm.Article id?" })).toEqual([]);
    // A tenant's row that no event names is still refused.
    const owned = "contains lines: Line[]  entity Line { client: Crm.Client id }";
    const [refused] = await found({ more: owned });
    expect(refused?.message).toMatch(/'Client' \('[^']*client'\)/);
  });

  it("is refused on a frozen backend", async () => {
    for (const platform of ["dotnet", "java", "python"]) {
      const [refused] = await found({ platform });
      expect(refused?.message, platform).toContain("'Party' ('Opened.party')");
    }
    const [foreign] = await found({ platform: "java", party: "Crm.Client id" });
    expect(foreign?.message).toContain("'Client' ('Opened.party')");
  });

  it("advises `unchecked` only where it is accepted", async () => {
    const UNCHECKED = "`<field>: <Target> id unchecked`";
    const [event] = await found({ platform: "java" });
    expect(event?.message).toContain(
      `in a value object of the event, whose field is declared ${UNCHECKED}`,
    );
    const [state] = await found({ platform: "java", more: "lead: Party id?" });
    expect(state?.message).not.toContain("unchecked");
    const [live] = await found({ more: "lead: Party id?", held: "loose: Loose?" });
    expect(live?.message).toContain(`declare the reference \`unchecked\` (${UNCHECKED})`);
  });

  it("refuses a state field an `unchecked` reference of an event can fill", async () => {
    const [refused] = await found({ more: "lead: Party id?", held: "loose: Loose?" });
    expect(refused?.message).toContain("'Party' ('lead')");
  });

  it("reports a row of a context the deployable does not host", async () => {
    const [unhosted] = await found({ party: "Crm.Client id", hosts: "Main" });
    expect(unhosted?.code).toBe("loom.tenancy-ref-unresolvable");
    expect(unhosted?.message).toContain("Opened");
  });
});

describe("the database a context that keeps only an event log lives in", () => {
  const bind = (name: string, contextName: string, kind: string, storageName: string) =>
    ({ name, contextName, kind, storageName }) as ResourceIR;
  const resources = [
    bind("a", "Near", "state", "pg"),
    bind("b", "Far", "state", "far"),
    bind("c", "Log", "eventLog", "pg"),
    bind("d", "FarLog", "eventLog", "far"),
    bind("e", "Files", "objectStore", "s3"),
  ];
  const shares = (x: string, y: string, names = ["a", "b", "c", "d", "e"]) =>
    sharesDatabase({ resourceNames: names }, { resources }, x, y);

  it("is the deployable's first, whichever storage the log names", () => {
    expect(shares("Log", "Near")).toBe(true);
    expect(shares("Log", "Far")).toBe(false);
    expect(shares("FarLog", "Near")).toBe(true);
    // As the generated app opens it.
    const sys = {
      resources,
      storages: ["pg", "far"].map((name) => ({ name, type: "postgres" })),
      deployables: [],
    } as unknown as Parameters<typeof contextDatabase>[0];
    const dep = {
      name: "d",
      platform: "node",
      resourceNames: ["a", "b", "c", "d", "e"],
    } as unknown as Parameters<typeof contextDatabase>[1];
    for (const ctx of ["Log", "FarLog"]) expect(contextDatabase(sys, dep, ctx)?.storage).toBe("pg");
  });

  it("is unknown for a context the deployable keeps nothing of", () => {
    expect(shares("Log", "Near", ["a", "b"])).toBeUndefined();
    expect(shares("Files", "Near")).toBeUndefined();
  });
});
