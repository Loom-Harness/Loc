// `internal` and `secret` on an event's field, a projection's column and a
// workflow's state: where the modifier cannot hold, it is refused
// (`validateHiddenRowFields`).  A refused model emits nothing, so no booted
// tier can carry these; `hidden-row-fields` boots what is honoured.

import { describe, expect, it } from "vitest";
import { eventHiddenFields, realtimeFrameOmittedFields } from "../../src/ir/plan/mask-points.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { toLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const model = (context: string, system = "", sources = "") => `system S {
  user { id: guid  role: string }
  subdomain Core { context Work has handlers {
    event Rung { note: Note id  text: string  tone: string secret  volume: int internal }
    aggregate Note has crud { text: string
      operation ring(tone: string) { emit Rung { note: id, text: text, tone: tone, volume: 1 } } }
    ${context}
  } }
  api WorkApi has routes(of: Core)
  storage pg { type: postgres }
  resource state { for: Work, kind: state, use: pg }
  ${system}
  deployable d { platform: node contexts: [Work] dataSources: [state] ${sources} serves: WorkApi port: 4000 auth: required }
}`;

async function load(context: string, system?: string, sources?: string) {
  const { model: ast, errors } = await parseString(model(context, system, sources));
  expect(errors).toEqual([]);
  return toLoomModel(ast);
}

const refused = async (context: string, system?: string, sources?: string) =>
  validateLoomModel(await load(context, system, sources)).flatMap((d) =>
    d.severity === "error" ? [`${d.code} ${d.source}`] : [],
  );

const WATCH = `workflow Watch { noteId: Note id  weight: int internal  seen: int
  create(r: Rung) by r.note { weight := r.volume  seen := 0 } }`;

describe("a field no read answers", () => {
  it.each([
    [
      "a projection's key",
      "projection P keyed by note { note: Note id internal  n: int  on(r: Rung) { n := 1 } }",
      "loom.mask-row-field Work/projection/P.note",
    ],
    [
      "a workflow's key",
      "workflow W { noteId: Note id secret  n: int  create(r: Rung) by r.note { n := 1 } }",
      "loom.mask-row-field Work/W.noteId",
    ],
    [
      "a column computed for the read",
      "projection P { t: string internal  from Note as n  select t = n.text }",
      "loom.mask-row-field Work/projection/P.t",
    ],
    ["a record's field", "response Slip { t: string secret }", "loom.mask-row-field Work/Slip.t"],
    [
      "a state field read off an instance",
      `${WATCH} queryHandler Q(note: Note id): int { let w = Watch.instance(note)  return w.weight }`,
      "loom.mask-row-field Work/Q",
    ],
  ])("cannot be %s", async (_, context, at) => {
    const hits = await refused(context);
    expect(hits.length).toBeGreaterThan(0);
    for (const hit of hits) expect(hit.startsWith(at)).toBe(true);
  });

  it.each([
    ["the workflow's own state", WATCH],
    [
      "a folded column",
      "projection P keyed by note { note: Note id  n: int internal  on(r: Rung) { n := r.volume } }",
    ],
    [
      "another state field, read off an instance",
      `${WATCH} queryHandler Q(note: Note id): int { let w = Watch.instance(note)  return w.seen }`,
    ],
  ])("may be %s", async (_, context) => {
    expect(await refused(context)).toEqual([]);
  });

  it("cannot be published to a broker, unless every `emit` accepts it", async () => {
    const broker = `storage bus { type: kafka }
      channelSource bellsOut { for: Bells, use: bus }`;
    const channel = "channel Bells { carries: Rung  delivery: broadcast  retention: log }";
    const hits = await refused(channel, broker, "channels: [bellsOut]");
    expect(hits).toEqual(Array(2).fill("loom.field-mask-event-broker Work/channel/Bells"));
  });

  it("is in no stored event a read shows, and in no pushed frame", async () => {
    const loom = await load("");
    const ctx = loom.systems[0]!.subdomains[0]!.contexts[0]!;
    expect(eventHiddenFields(ctx)).toEqual([{ event: "Rung", fields: ["tone", "volume"] }]);
    expect(realtimeFrameOmittedFields(ctx, new Set(["Rung"]))).toEqual({
      Rung: ["tone", "volume"],
    });
  });
});
