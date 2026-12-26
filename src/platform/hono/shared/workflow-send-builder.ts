import { ref } from "../../../generator/_imports/symbol.js";
import { type TsDeclaration, tsLocal, tsNamed } from "../../../generator/_imports/ts.js";
import { DOMAIN_NAMES } from "../../../generator/_symbols/plan.js";
import type { WorkflowStmtTarget } from "../../../generator/_workflow/stmt-target.js";
import { renderBodyType } from "../../../generator/typescript/render-module-expr.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import { EFFECT_KEY_SEPARATOR } from "../../../ir/plan/effect-key.js";
import { sendEffectStep, sendsIn } from "../../../ir/plan/workflow-sends.js";
import { isScalarVariant, variantTag } from "../../../ir/stdlib/unions.js";
import type {
  BoundedContextIR,
  ExprIR,
  FieldIR,
  PayloadIR,
  TypeIR,
  WorkflowStmtIR,
} from "../../../ir/types/loom-ir.js";
import { declaredResponseFor } from "../../../ir/util/declared-response.js";
import { responseWireFor } from "../../../ir/util/response-wire.js";
import { sentLocal } from "./handler-reads.js";
import { needsRevival, reviveTs } from "./json-revive.js";

// ---------------------------------------------------------------------------
// Workflow `send` → Hono.
//
// A send dispatches the record to its handler (`dispatch<Record>`) on the
// handle and dispatcher of the body it sits in: a `transactional` body's
// transaction and deferred dispatcher, a reaction's, or the connection of a
// body that holds none (which sends only queries).  The send commits nothing
// itself; the handler's own transaction joins the body's.  `sendPrincipal`
// says whose `currentUser` the dispatch is given.
// ---------------------------------------------------------------------------

/** The record a send dispatches to: its declared fields and whether its
 *  `dispatch<Record>` takes the caller's user. */
export interface SentRecord {
  /** The dispatch module (`~/http/<context>-dispatch`) and its function. */
  readonly module: string;
  readonly fn: string;
  readonly usesUser: boolean;
  readonly fields: readonly FieldIR[];
  /** The database the record's context keeps its state in, on a deployable
   *  with several; absent with one. */
  readonly database?: string;
  /** A query: it commits nothing, so one to another database needs no effect
   *  key (its dispatch takes its own database's handle, `onDatabase`). */
  readonly query?: boolean;
  /** \`<Context>.<Record>\`, when a test makes sends fail (\`fail send\`): the send
   *  asks the fault switch first. */
  readonly fault?: string;
  /** The TypeScript type of the handler's declared result, with each payload
   *  and error record spelled as its fields (node declares no type for them). */
  readonly resultTs?: string;
  /** The result in domain form, as a function of what the dispatch answers;
   *  absent when the two are one value.  A dispatch answers the wire form, the
   *  one its route sends, and the body that bound it computes on domain values:
   *  a money amount is a `Decimal`, an instant a `Date`. */
  readonly revive?: string;
  /** The start counts its requests (`rateLimited`): the route that starts it
   *  says it is the entry, a `send` does not. */
  readonly counted?: boolean;
  /** A workflow start whose body, or a start it sends, keys an outside effect:
   *  the send hands it its own effect key as that body's base (`runSent`). */
  readonly keyed?: boolean;
}

/** The records `ctx`'s answers are spelled by: its declared ones, and one per
 *  aggregate and part, under its own name, of the rows its API read carries
 *  (`responseWireFor`).  A dispatch that answers an aggregate answers that
 *  read, so the body that binds it holds those fields and no domain object. */
export function answerRecords(ctx: BoundedContextIR): PayloadIR[] {
  const held = ctx.aggregates
    .flatMap((a) => [a, ...a.parts])
    .filter((e) => declaredResponseFor(ctx.payloads, e))
    .map((e) => ({
      name: e.name,
      kind: "response" as const,
      synthesized: true,
      fields: responseWireFor(ctx.payloads, e).map((r) => ({
        name: r.name,
        type: r.type,
        optional: r.optional,
      })),
    }));
  return [...ctx.payloads, ...held];
}

/** The {@link SentRecord.revive} of a handler that answers `t`. */
export function resultRevival(
  t: TypeIR | undefined,
  contexts: readonly BoundedContextIR[],
): { revive?: string } {
  return t && needsRevival(t, contexts)
    ? { revive: `(json: unknown) => (json == null ? json : ${reviveTs(t, "json", contexts)})` }
    : {};
}

/** `t` as a TypeScript type in which a `payload` / `error` record is its own
 *  fields, inline (the dispatch answers the record as a plain tagged object), and an
 *  aggregate the read-only row.  A dispatch that answers an aggregate answers its
 *  API read: `answerRecords` spells that. */
export function structuralResultTs(
  t: TypeIR,
  ctx: BoundedContextIR,
  records: readonly PayloadIR[] = ctx.payloads,
): string {
  const own = (v: TypeIR): string | undefined => {
    if (v.kind !== "entity") return undefined;
    const rec = records.find((r) => r.name === v.name && !r.variants);
    return rec
      ? `{ ${rec.fields
          .map((f) => {
            const type: TypeIR =
              f.optional && f.type.kind !== "optional"
                ? { kind: "optional", inner: f.type }
                : f.type;
            return `${f.name}: ${structuralResultTs(type, ctx, records)}`;
          })
          .join("; ")} }`
      : undefined;
  };
  switch (t.kind) {
    case "optional":
      return `${structuralResultTs(t.inner, ctx, records)} | null`;
    case "array":
      return `(${structuralResultTs(t.element, ctx, records)})[]`;
    case "union":
      return `(${t.variants
        .map((v) => {
          const tag = JSON.stringify(variantTag(v));
          if (v.kind === "none") return `{ type: "none" }`;
          const inline = own(v);
          if (inline) return `({ type: ${tag} } & ${inline})`;
          return isScalarVariant(v)
            ? `{ type: ${tag}; value: ${renderBodyType(v, ctx)} }`
            : `({ type: ${tag} } & ${renderBodyType(v, ctx)})`;
        })
        .join(" | ")})`;
    case "primitive":
    case "id":
    case "enum":
    case "valueobject":
    case "entity":
    case "genericInstance":
    case "none":
    case "slot":
    case "action":
      return own(t) ?? renderBodyType(t, ctx);
    default: {
      const unreachable: never = t;
      return unreachable;
    }
  }
}

/** A handle and the dispatcher that buffers or delivers its events. */
export interface SendScope {
  readonly handle: string;
  readonly events: string;
}

export interface SendRendering {
  /** The handle and dispatcher the body itself runs on. */
  readonly body: SendScope;
  /** `<context>.<record>` → the record's dispatch entry. */
  readonly records: ReadonlyMap<string, SentRecord>;
  /** The database the body runs on, on a deployable with several: a send to a
   *  record of another database is an `own-database` send (`sendDelivery`). */
  readonly database?: string;
  /** The result the body answers whole: its serialized form is bound beside it
   *  (`sentLocal`), and the domain form only when the body reads it. */
  readonly answered?: { readonly name: string; readonly read: boolean };
}

/** True when `sent`, sent from a body running on `database`, is a send to
 *  another database of the deployable (`sendDelivery` → `own-database`; the
 *  validator refuses one that would join a transaction). */
export function crossesDatabase(
  sent: SentRecord | undefined,
  database: string | undefined,
): boolean {
  if (sent?.query) return false;
  return sent?.database !== undefined && database !== undefined && sent.database !== database;
}

/** The variables a body keys its sends with, those to another database and
 *  those reaching a keyed start:
 *  the effect-key base (`EFFECT_KEY_BASES`, rendered by the caller as `base`)
 *  and the position of the next such send. */
export function sendKeyLines(
  statements: readonly WorkflowStmtIR[],
  cx: Pick<SendRendering, "records" | "database">,
  base: string,
  indent: string,
): string[] {
  const keys = sendsIn(statements).some((s) => {
    const sent = cx.records.get(`${s.context}.${s.record}`);
    return sent?.keyed === true || crossesDatabase(sent, cx.database);
  });
  return keys
    ? [`${indent}const __sendBase: string = ${base};`, `${indent}let __sendPosition = 0;`]
    : [];
}

const SEND_ON_DATABASE = "sendOnDatabase";

/** `sendOnDatabase`: one send to another database of the deployable, run once
 *  under its effect key (`sendOnce`, `send-result-store-builder.ts`).  The
 *  handler's events go out once its transaction there has committed; a key that
 *  answers a stored result raises none. */
export const sendOnDatabaseDecl = (): TsDeclaration => ({
  name: SEND_ON_DATABASE,
  lines: sendOnDatabaseLines(),
});

function sendOnDatabaseLines(): string[] {
  return [
    `/** Run one send on database \`database\` under its effect key \`key\`, or answer the`,
    ` *  result a run under the same key stored. */`,
    `async function ${SEND_ON_DATABASE}<T>(database: ${TT.DatabaseName}, key: string, events: ${TT.DomainEventDispatcher}, send: (tx: ${TT.NodePgDatabase}<typeof ${TT.schema}>, events: ${TT.DomainEventDispatcher}) => Promise<T>): Promise<T> {`,
    `  const deferred = ${T.deferredDispatcher}(events);`,
    `  const done = await ${T.sendOnce}(${T.databaseHandle}(database), key, (tx) => send(tx as unknown as ${TT.NodePgDatabase}<typeof ${TT.schema}>, deferred));`,
    `  if (done.ran) await deferred.flush();`,
    `  return done.result;`,
    `}`,
  ];
}

/** The `send` leaf of the Hono workflow statement target. */
export function honoSendLeaf(
  cx: SendRendering,
  renderArg: (e: ExprIR) => string,
  /** The type the body binds an answer by, where the record states none. */
  typeOf: (t: TypeIR) => string,
): Required<Pick<WorkflowStmtTarget, "send">> {
  /** The record literal a send builds: its given fields, the declared
   *  default of an omitted one, `null` for an omitted optional one. */
  const recordLiteral = (st: Extract<WorkflowStmtIR, { kind: "send" }>, sent: SentRecord) => {
    const given = new Map(st.fields.map((f) => [f.name, f.value]));
    const parts = sent.fields.flatMap((f) => {
      const v = given.get(f.name);
      if (v) return [`${f.name}: ${renderArg(v)}`];
      if (f.default) return [`${f.name}: ${renderArg(f.default)}`];
      return f.optional || f.type.kind === "optional" ? [`${f.name}: null`] : [];
    });
    return `{ ${parts.join(", ")} }`;
  };

  /** What a `let r = send …` binds: the answer of `run` in domain form. */
  const inDomain = (type: TypeIR, sent: SentRecord, run: string): string =>
    `${sent.revive ? `(${sent.revive})` : ""}(${run}) as unknown as ${sent.resultTs ?? typeOf(type)}`;

  const bound = (
    result: { name: string; type: TypeIR },
    sent: SentRecord,
    run: string,
    indent: string,
  ): string[] => {
    const name = DOMAIN_NAMES.ts.binding(result.name);
    if (cx.answered?.name !== result.name)
      return [`${indent}const ${name} = ${inDomain(result.type, sent, run)};`];
    const wire = sentLocal(name);
    return [
      `${indent}const ${wire} = ${run};`,
      ...(cx.answered.read
        ? [`${indent}const ${name} = ${inDomain(result.type, sent, wire)};`]
        : []),
    ];
  };

  let seq = 0;
  return {
    send: (st, indent) => {
      const sent = cx.records.get(`${st.context}.${st.record}`);
      if (!sent) {
        throw new Error(
          `workflow send of ${st.context}.${st.record}: the record has no dispatch entry (its one catcher is a workflow create or a paged handler)`,
        );
      }
      const dispatch = ref(tsNamed(sent.module, sent.fn));
      const user = sent.usesUser ? ", currentUser" : "";
      const gate = sent.fault ? [`${indent}${T.checkSend}(${JSON.stringify(sent.fault)});`] : [];
      const crosses = crossesDatabase(sent, cx.database);
      if (crosses || sent.keyed) {
        // A send to another database commits there by itself, under its
        // effect key (`sendOnDatabase`); it never joins a transaction of the
        // body (`loom.workflow-step-cross-storage`).
        seq += 1;
        const key = `__sendKey${seq}`;
        const sep = JSON.stringify(
          `${EFFECT_KEY_SEPARATOR}${sendEffectStep(st)}${EFFECT_KEY_SEPARATOR}`,
        );
        // A keyed start runs under this send's key, so a retry of the sender
        // repeats the started body's own keys.
        const under = (call: string): string =>
          sent.keyed ? `${T.runSent}(${key}, () => ${call})` : call;
        const run = crosses
          ? `await ${ref(tsLocal(SEND_ON_DATABASE))}(${JSON.stringify(sent.database)}, ${key}, ${cx.body.events}, (__tx, __events) => ${under(`${dispatch}(__tx, __events, ${recordLiteral(st, sent)}${user})`)})`
          : `await ${under(`${dispatch}(${cx.body.handle}, ${cx.body.events}, ${recordLiteral(st, sent)}${user})`)}`;
        const keyLine = `${indent}const ${key} = __sendBase + ${sep} + __sendPosition++;`;
        if (!st.result) return [...gate, keyLine, `${indent}${run};`];
        return [...gate, keyLine, ...bound(st.result, sent, run, indent)];
      }
      const call = `await ${dispatch}(${cx.body.handle}, ${cx.body.events}, ${recordLiteral(st, sent)}${user})`;
      if (!st.result) return [...gate, `${indent}${call};`];
      return [...gate, ...bound(st.result, sent, call, indent)];
    },
  };
}
