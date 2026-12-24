// `internal` and `secret` on an event's field, a projection's column and a
// workflow's state: where the modifier cannot hold, it is refused
// (`validateHiddenRowFields`).  A refused model emits nothing, so no booted
// tier can carry these; `hidden-row-fields` boots what is honoured.

import { describe, expect, it } from "vitest";
import { entrySurface } from "../../src/ir/plan/entry-surface.js";
import {
  eventHiddenFields,
  type MaskPoint,
  realtimeFrameOmittedFields,
} from "../../src/ir/plan/mask-points.js";
import { onlyTenancyView } from "../../src/ir/util/tenancy-view.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { toLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";
import { theSystem } from "../_helpers/system-view.js";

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

  // The rows a handler answers whole; a workflow's instance has its own case.  `has handlers` declares the
  // records itself, so the author's own stand alone here.
  it.each([
    [
      "an aggregate",
      `response NoteResponse { text: string  pin: string }
      queryHandler Q(note: Note id): NoteResponse { let n = Note.get(note)  return n }`,
      ["loom.payload-response-field Work/NoteResponse"],
    ],
    [
      "a part",
      `response LineResponse { size: int  maker: string }
      queryHandler Q(note: Note id): LineResponse[] { let n = Note.get(note)  return n.lines }`,
      ["loom.payload-response-field Work/LineResponse"],
    ],
    [
      "a projection",
      `projection P keyed by note { note: Note id  tone: string secret  on(r: Rung) { tone := r.tone } }
      response Tone { tone: string }
      queryHandler Q(note: Note id): Tone[] { let r = P.all()  return r.map(x => Tone { tone: x.tone }) }`,
      ["loom.mask-flow Work/Q"],
    ],
  ])("cannot be named by a record %s is answered as", async (_, context, at) => {
    const { model: ast, errors } = await parseString(
      model(context)
        .replace("Work has handlers", "Work")
        .replace(
          "aggregate Note has crud { text: string",
          `aggregate Note { text: string  pin: string secret
            contains lines: Line[]  entity Line { size: int  maker: string secret }`,
        )
        .replace(/api WorkApi.*/, 'api WorkApi { route GET "/q/{note}" -> Work.Q }'),
    );
    expect(errors).toEqual([]);
    const hits = validateLoomModel(await toLoomModel(ast)).filter((d) => d.severity === "error");
    expect(hits.map((d) => `${d.code} ${d.source}`)).toEqual(at);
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

  it("may cross a broker when `internal`, and not when `secret`", async () => {
    const broker = `storage bus { type: kafka }
      channelSource bellsOut { for: Bells, use: bus }`;
    const channel = "channel Bells { carries: Rung  delivery: broadcast  retention: log }";
    const hits = await refused(channel, broker, "channels: [bellsOut]");
    expect(hits).toEqual(["loom.field-mask-event-broker Work/channel/Bells"]);
  });

  it("is in nothing an entry serves of the three", async () => {
    const loom = await load(`${WATCH}
      channel Bells { carries: Rung  delivery: broadcast  retention: ephemeral }
      projection P keyed by note { note: Note id  n: int internal  t: string secret
        on(r: Rung) { n := r.volume  t := r.tone } }`);
    const sys = theSystem(loom);
    const contexts = sys.subdomains[0]!.contexts;
    const ctx = contexts[0]!;
    const served = (p: MaskPoint): string[] | undefined => {
      switch (p.kind) {
        case "eventFrame": {
          const omitted = realtimeFrameOmittedFields(ctx, new Set([p.event]))[p.event] ?? [];
          const event = ctx.events.find((e) => e.name === p.event)!;
          return event.fields.map((f) => f.name).filter((f) => !omitted.includes(f));
        }
        case "projectionRows":
          return ctx.projections
            .find((x) => x.name === p.projection)!
            .wireShape!.map((f) => f.name);
        case "workflowInstance":
          return ctx.workflows
            .find((w) => w.name === p.workflow)!
            .instanceWireShape!.map((f) => f.name);
        default:
          return undefined;
      }
    };
    const seen = new Map<string, string[]>();
    for (const e of entrySurface({
      deployable: sys.deployables[0]!,
      contexts,
      sys: onlyTenancyView(sys, "test"),
    }).entries) {
      for (const p of e.maskPoints) {
        const fields = served(p);
        if (fields) seen.set(p.kind, fields);
      }
    }
    expect(Object.fromEntries(seen)).toEqual({
      eventFrame: ["note", "text"],
      projectionRows: ["note"],
      workflowInstance: ["noteId", "seen"],
    });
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
