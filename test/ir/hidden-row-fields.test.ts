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

const model = (context: string, system = "", sources = "", routes = "", stores = "") => `system S {
  user { id: guid  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core { context Work has handlers {
    published event Rung { note: Note id  text: string  tone: string secret  volume: int internal }
    aggregate Note has crud { text: string
      operation ring(tone: string) { emit Rung { note: id, text: text, tone: tone, volume: 1 } } }
    ${context}
  } }
  api WorkApi has routes(of: Core) ${routes}
  storage pg { type: postgres }
  resource state { for: Work, kind: state, use: pg }
  ${system}
  deployable d { platform: node contexts: [Work] dataSources: [state${stores}] ${sources} serves: WorkApi port: 4000 auth: required }
}`;

async function load(...parts: Parameters<typeof model>) {
  const { model: ast, errors } = await parseString(model(...parts));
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
      "a `secret` state field answered off an instance",
      `workflow Watch { noteId: Note id  heard: string secret
        create(r: Rung) by r.note { heard := r.tone } }
      query Q { note: Note id }
      queryHandler Q(q: Q): string { let w = Watch.instance(q.note)  return w.heard }`,
      "loom.mask-flow Work/Q",
    ],
  ])("cannot be %s", async (_, context, at) => {
    const hits = await refused(context);
    expect(hits.length).toBeGreaterThan(0);
    for (const hit of hits) expect(hit.startsWith(at)).toBe(true);
  });

  // `has handlers` declares the record itself, so the author's own stands alone here.
  it("cannot be named by the record an instance is answered as", async () => {
    const context = `workflow Watch { noteId: Note id  heard: string secret  loud: int internal
        create(r: Rung) by r.note { heard := r.tone  loud := 1 } }
      response NoteResponse { text: string }
      response WatchInstance { noteId: Note id  heard: string  loud: int }
      query Q { note: Note id }
      queryHandler Q(q: Q): WatchInstance { let w = Watch.instance(q.note)  return w }`;
    const { model: ast, errors } = await parseString(
      model(context, "", "", '{ route GET "/q/{note}" send Work.Q }')
        .replace("Work has handlers", "Work")
        .replace(" has crud", "")
        .replace("has routes(of: Core) ", ""),
    );
    expect(errors).toEqual([]);
    const hits = validateLoomModel(await toLoomModel(ast)).filter((d) => d.severity === "error");
    expect(hits.map((d) => `${d.code} ${d.source}`)).toEqual([
      "loom.mask-row-field Work/WatchInstance.heard",
      "loom.mask-row-field Work/WatchInstance.loud",
    ]);
  });

  // The rows a handler answers whole; a workflow's instance has its own case.  `has handlers` declares the
  // records itself, so the author's own stand alone here.
  it.each([
    [
      "an aggregate",
      `response NoteResponse { text: string  pin: string }
      response LineResponse { size: int }
      query Q { note: Note id }
      queryHandler Q(q: Q): NoteResponse { let n = Note.get(q.note)  return n }`,
      ["loom.payload-response-field Work/NoteResponse"],
    ],
    [
      "a part",
      `response LineResponse { size: int  maker: string }
      response NoteResponse { text: string }
      query Q { note: Note id }
      queryHandler Q(q: Q): LineResponse[] { let n = Note.get(q.note)  return n.lines }`,
      ["loom.payload-response-field Work/LineResponse"],
    ],
    [
      "a projection",
      `projection P keyed by note { note: Note id  tone: string secret  on(r: Rung) { tone := r.tone } }
      response NoteResponse { text: string }
      response LineResponse { size: int }
      response Tone { tone: string }
      query Q { note: Note id }
      queryHandler Q(q: Q): Tone { let r = P.get(q.note)  return Tone { tone: r.tone } }`,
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
        .replace(/api WorkApi.*/, 'api WorkApi { route GET "/q/{note}" send Work.Q }'),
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
      "an `internal` state field, read off an instance",
      `${WATCH} query Q { note: Note id }  queryHandler Q(q: Q): int { let w = Watch.instance(q.note)  return w.weight }`,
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

  it("is in nothing an entry serves of a stored event", async () => {
    const loom = await load(
      `event Sealed { box: Box id, label: string, code: string secret, weight: int internal }
      event Opened { box: Box id }
      aggregate Box persistedAs: eventLog {
        label: string
        create seal(label: string, code: string) {
          emit Sealed { box: id, label: label, code: code, weight: 3 } }
        apply(e: Sealed) { label := e.label }
      }
      channel Seals { carries: Sealed  delivery: queue  retention: work }
      channel Openings { carries: Opened  delivery: broadcast  retention: ephemeral }
      workflow Ship { boxId: Box id  n: int  create(s: Sealed) by s.box { n := 1 } }
      response Slip { body: json }
      response Tries { n: int }
      query Stuck { }
      queryHandler Stuck(q: Stuck): DeadLetter paged { let r = DeadLetter.all()  return r }
      query Raw { id: DeadLetter id }
      queryHandler Raw(q: Raw): json { let r = DeadLetter.get(q.id)  return r.payload }
      query Copied { id: DeadLetter id }
      queryHandler Copied(q: Copied): Slip {
        let r = DeadLetter.get(q.id)
        return Slip { body: r.payload } }
      query Counted { id: DeadLetter id }
      queryHandler Counted(q: Counted): Tries {
        let r = DeadLetter.get(q.id)
        return Tries { n: r.attempts } }
      command Redrive { id: DeadLetter id }
      commandHandler Redrive(cmd: Redrive) {
        let r = DeadLetter.get(cmd.id)
        let p = r.payload
        r.retry() }`,
      "resource log { for: Work, kind: eventLog, use: pg }",
      "",
      `{ route GET "/stuck" send Work.Stuck  route GET "/raw/{id}" send Work.Raw
         route GET "/copied/{id}" send Work.Copied  route GET "/counted/{id}" send Work.Counted
         route POST "/redrive/{id}" send Work.Redrive }`,
      ", log",
    );
    const sys = theSystem(loom);
    const contexts = sys.subdomains[0]!.contexts;
    const ctx = contexts[0]!;
    const shown = (event: string): string[] => {
      const hidden = eventHiddenFields(ctx).find((h) => h.event === event)?.fields ?? [];
      const fields = ctx.events.find((e) => e.name === event)!.fields.map((f) => f.name);
      return fields.filter((f) => !hidden.includes(f));
    };
    const served = new Map<string, string[]>();
    for (const e of entrySurface({ deployable: sys.deployables[0]!, contexts, sys }).entries) {
      for (const p of e.maskPoints) {
        const events =
          p.kind === "deadLetter"
            ? [p.event]
            : p.kind === "eventStream"
              ? ctx.aggregates.find((a) => a.name === p.aggregate)!.appliers!.map((a) => a.event)
              : [];
        for (const event of events) {
          served.set(`${p.kind} ${e.owner.handler} ${event}`, shown(event));
        }
      }
    }
    // Neither the handler that reads another column nor the one that answers
    // nothing serves the payload, and no dead letter holds an event the outbox
    // does not deliver.
    expect(Object.fromEntries(served)).toEqual({
      "deadLetter Copied Sealed": ["box", "label"],
      "deadLetter GetWorkDeadLetterById Sealed": ["box", "label"],
      "deadLetter ListWorkDeadLetters Sealed": ["box", "label"],
      "deadLetter Raw Sealed": ["box", "label"],
      "deadLetter Stuck Sealed": ["box", "label"],
      "eventStream BoxEvents Sealed": ["box", "label"],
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
