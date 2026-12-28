// A workflow's instance has one serializer: its `<W>Instance` record's, or its own where
// the context declares no record.  Which module declares it has no wire effect, so no booted
// tier sees a second copy.
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { errorsIn } from "../../_helpers/generated-tsc.js";
import { workflowText } from "../../_helpers/node-layout.js";

const model = (context: string, body: string, api: string): string => `
system S {
  subdomain M { context C ${context} {
    aggregate Door is optimisticallyConcurrent { name: string  create(name: string) { } }
    ${body}
    workflow Watch {
      door: Door id
      since: datetime
      code: string internal
      create(door: Door id, at: datetime): Watch { since := at  code := "k"  return this }
    }
  } }
  api Api ${api}
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node, contexts: [C], dataSources: [st], serves: Api, port: 3000 }
}
language Domain { term Door { plural: Doors }  term Watch { plural: Watches } }
`;

/** The record a context without `has handlers` answers its aggregate with. */
const DOOR = "response DoorResponse { name: string }";

/** Every file declaring `watchInstanceWire`, with the declaration's body. */
const declared = (files: ReadonlyMap<string, string>): [string, string][] =>
  [...files].flatMap(([path, text]) => {
    const at = text.indexOf("export function watchInstanceWire(");
    return at < 0 ? [] : [[path, text.slice(at, text.indexOf("\n}", at))]];
  });

const WORKFLOWS = "api/host/workflows.ts";

describe("a workflow's own routes answer its instance", () => {
  it.each([
    [
      "the record names what a read shows",
      "has handlers",
      "",
      "has routes(of: M)",
      "api/c/record-wires.ts",
      ["door", "since"],
    ],
    [
      "no record",
      "",
      DOOR,
      '{ route POST "/watches" send C.StartWatch }',
      "api/host/workflows.wire.ts",
      ["door", "since"],
    ],
    [
      "a record names less",
      "",
      `${DOOR}  response WatchInstance { door: Door id }`,
      '{ route POST "/watches" send C.StartWatch }',
      "api/c/record-wires.ts",
      ["door"],
    ],
  ])("%s", async (_, context, body, api, module, fields) => {
    const files = await generateSystemFiles(model(context, body, api));
    const [[path, text] = ["", ""], ...others] = declared(files);
    expect(others).toEqual([]);
    expect(path).toBe(module);
    for (const field of ["door", "since", "code"])
      expect(text.includes(`${field}:`), field).toBe(fields.includes(field));
    expect(workflowText(files)).toContain("watchInstanceWire(");
    expect(errorsIn(files, [WORKFLOWS, module]).filter((e) => /Wire/.test(e))).toEqual([]);
  });
});
