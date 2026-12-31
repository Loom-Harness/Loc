// D-REF-ADMISSION (docs/decisions/D-REF-ADMISSION.md) on the frozen backends:
// a frozen backend saves a workflow's state, its stream and a folded row without asking for
// the rows they name, so it refuses a model where one of them would have to be asked for
// (`askedStateReferences`).  Node asks: the corpus fixture `workflow-state-references`.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/ir.js";

const source = (platform: string, members: string, log = ""): string => `
system R {
  user { id: string  tenantId: Org id }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Org
    context Main has handlers {
      aggregate Org { name: string }
      aggregate Plan has crud { name: string }
      aggregate Note is tenantOwned has crud {
        text: string
        operation file() { emit Filed { note: id } }
        operation link(other: Note id) { emit Linked { note: this.id, other: other } }
      }
      event Filed is tenantOwned { note: Note id }
      event Linked is tenantOwned { note: Note id  other: Note id }
      ${members}
    }
  }
  api MainApi has routes(of: Core)
  storage pg { type: postgres }
  resource st { for: Main, kind: state, use: pg }
  ${log}
  deployable d { platform: ${platform}, contexts: [Main], resources: [st${log ? ", lg" : ""}], serves: MainApi, port: 3000, auth: required, tenant: user.tenantId }
}
`;
const LOG = "resource lg { for: Main, kind: eventLog, use: pg }";

const refused = async (platform: string, members: string, log?: string): Promise<string[]> =>
  validateLoomModel(await buildLoomModel(source(platform, members, log)))
    .filter((d) => /checked reference in a workflow's state/.test(d.message))
    .map((d) => d.message.match(/^.*?'([^']+)' \(/)![1]!);

describe("a reference in a workflow's state on a frozen backend", () => {
  const asked: readonly [string, string, string?][] = [
    ["Main.Row.note", "workflow Row { note: Note id  create(note: Note id) { } }"],
    [
      "Main.Follow.other",
      "workflow Follow { note: Note id  other: Note id?  create(e: Linked) by e.note { other := e.other } }",
    ],
    ["Main.Other.note", "workflow Other { note: Note id  create(e: Linked) by e.other { } }"],
    [
      "Main.Links.other",
      "projection Links key: note { note: Note id  other: Note id?  on(e: Linked) { other := e.other } }",
    ],
    [
      "Main.Trail.Linked.other",
      "workflow Trail persistedAs: eventLog { note: Note id  create(e: Filed) by e.note { emit Linked { note: e.note, other: e.note } }  apply(t: Linked) { } }",
      LOG,
    ],
  ];
  it.each(asked)("refuses %s", async (name, members, log) => {
    expect(await refused("node", members, log)).toEqual([]);
    for (const platform of ["dotnet", "java", "python"])
      expect(await refused(platform, members, log), platform).toContain(name);
  });

  it("keeps a key that is the id of the row that raised the event, and shared data", async () => {
    for (const members of [
      "workflow Ack { note: Note id  create(e: Filed) by e.note { } }",
      "projection Files key: note { note: Note id  times: int  on(e: Filed) { times := times + 1 } }",
      "workflow Pick { plan: Plan id  create(plan: Plan id) { } }",
    ])
      expect(await refused("java", members)).toEqual([]);
    // A handler raises it too, with an id its caller gave.
    expect(
      await refused(
        "java",
        `command Say { note: Note id }
         commandHandler Say(cmd: Say): int { emit Filed { note: cmd.note }  return 1 }
         workflow Ack { note: Note id  create(e: Filed) by e.note { } }`,
      ),
    ).toEqual(["Main.Ack.note"]);
  });
});
