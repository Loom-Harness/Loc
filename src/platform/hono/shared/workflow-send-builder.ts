import { ref } from "../../../generator/_imports/symbol.js";
import { type TsDeclaration, tsLocal, tsNamed } from "../../../generator/_imports/ts.js";
import { DOMAIN_NAMES } from "../../../generator/_symbols/plan.js";
import type { WorkflowStmtTarget } from "../../../generator/_workflow/stmt-target.js";
import { STORE_WORK } from "../../../generator/typescript/open-repository.js";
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
import { declaresMask, wireMaskable } from "../../../ir/util/mask-of.js";
import { responseWireFor } from "../../../ir/util/response-wire.js";
import { WORK } from "./body-frame.js";
import { sentLocal } from "./handler-reads.js";
import { type AnsweredField, type AnswerShapes, answeredValue } from "./json-revive.js";

// ---------------------------------------------------------------------------
// Workflow `send` → Hono.
//
// A send dispatches the record to its handler (`dispatch<Record>`) on the `work` of
// the body it sits in: a `transactional` body's transaction, a reaction's, or none for
// a body that sends only queries.  The send commits nothing itself; the handler's own
// transaction joins the body's, and the handler runs for the body's caller.
// ---------------------------------------------------------------------------

/** The record a send dispatches to. */
export interface SentRecord {
  /** The dispatch module (`~/http/<context>-dispatch`) and its function. */
  readonly module: string;
  readonly fn: string;
  readonly fields: readonly FieldIR[];
  /** The fields whose absence the handler tells from `null`, as over HTTP: a
   *  merge patch (RS-47) keeps the stored value, a create takes the default. */
  readonly mayBeAbsent?: ReadonlySet<string>;
  /** The database the record's context keeps its state in, on a deployable
   *  with several; absent with one. */
  readonly database?: string;
  /** A query: it commits nothing, so one to another database needs no effect
   *  key (its dispatch goes on its own database). */
  readonly query?: boolean;
  /** \`<Context>.<Record>\`, when a test makes sends fail (\`fail send\`): the send
   *  asks the fault switch first. */
  readonly fault?: string;
  /** The result in domain form, from the local that holds what the dispatch answers;
   *  absent when the two are one value.  A dispatch answers the wire form, the
   *  one its route sends, and the body that bound it computes on domain values:
   *  a money amount is a `Decimal`, an instant a `Date`. */
  readonly domain?: (at: string) => string;
  /** The start counts its requests (`rateLimited`): the route that starts it
   *  says it is the entry, a `send` does not. */
  readonly counted?: boolean;
  /** The start waits for another service outside a transaction: the route that starts it
   *  declares that. */
  readonly waits?: boolean;
  /** A workflow start whose body, or a start it sends, keys an outside effect:
   *  the send hands it its own effect key as that body's base (`runSent`). */
  readonly keyed?: boolean;
}

/** What the answers of `contexts` are spelled by: their declared records, and one per
 *  aggregate and part, under its own name, of the rows its API read carries
 *  (`responseWireFor`).  A dispatch that answers an aggregate answers that read, so the
 *  body that binds it holds those fields and no domain object. */
export function answerShapes(contexts: readonly BoundedContextIR[]): AnswerShapes {
  const records = new Map<string, AnsweredField[]>();
  for (const ctx of contexts) {
    for (const p of ctx.payloads)
      if (!p.variants)
        records.set(
          p.name,
          p.fields.map((f) => ({
            name: f.name,
            type: f.type,
            optional: f.optional,
            masked: declaresMask(f),
          })),
        );
    for (const e of ctx.aggregates.flatMap((a) => [a, ...a.parts])) {
      const declared = declaredResponseFor(ctx.payloads, e);
      if (!declared) continue;
      const rows = responseWireFor(ctx.payloads, e).map((r) => ({
        name: r.name,
        type: r.type,
        optional: r.optional,
        masked: wireMaskable(r),
      }));
      records.set(e.name, rows);
      // The record by its own name: a field of it is masked where the aggregate's is.
      const own = new Set(declared.fields.map((f) => f.name));
      records.set(
        declared.name,
        rows.filter((r) => own.has(r.name)),
      );
    }
  }
  return { records, valueObjects: contexts.flatMap((c) => c.valueObjects) };
}

/** The {@link SentRecord.domain} of a handler that answers `t`. */
export function resultInDomain(
  t: TypeIR | undefined,
  shapes: AnswerShapes,
): Pick<SentRecord, "domain"> {
  // An id, by itself, crosses as the id it is.
  if (t === undefined || t.kind === "id" || answeredValue(t, "v", shapes) === "v") return {};
  return { domain: (at) => answeredValue(t, at, shapes) };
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
    const rec = records.find((r) => r.name === v.name);
    if (rec?.variants)
      return structuralResultTs({ kind: "union", variants: rec.variants }, ctx, records);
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

export interface SendRendering {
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
    `function ${SEND_ON_DATABASE}<T>(${WORK}: ${STORE_WORK}, database: ${TT.DatabaseName}, key: string, send: (${WORK}: ${STORE_WORK}) => Promise<T>): Promise<T> {`,
    `  return ${T.sendOnce}(${WORK}.on(database), key, send);`,
    `}`,
  ];
}

/** The `send` leaf of the Hono workflow statement target. */
export function honoSendLeaf(
  cx: SendRendering,
  renderArg: (e: ExprIR) => string,
): Required<Pick<WorkflowStmtTarget, "send">> {
  /** The record literal a send builds: its given fields, the declared
   *  default of an omitted one, `null` for an omitted optional one.  An
   *  omitted field the handler tells from `null` stays out. */
  const recordLiteral = (st: Extract<WorkflowStmtIR, { kind: "send" }>, sent: SentRecord) => {
    const given = new Map(st.fields.map((f) => [f.name, f.value]));
    const parts = sent.fields.flatMap((f) => {
      const v = given.get(f.name);
      if (v) return [`${f.name}: ${renderArg(v)}`];
      if (f.default) return [`${f.name}: ${renderArg(f.default)}`];
      if (sent.mayBeAbsent?.has(f.name)) return [];
      return f.optional || f.type.kind === "optional" ? [`${f.name}: null`] : [];
    });
    return `{ ${parts.join(", ")} }`;
  };

  /** What a `let r = send …` binds: the answer of `run`, and its domain form where the
   *  body reads it and it is another value. */
  const bound = (result: string, sent: SentRecord, run: string, indent: string): string[] => {
    const name = DOMAIN_NAMES.ts.binding(result);
    const whole = cx.answered?.name === result;
    if (!whole && !sent.domain) return [`${indent}const ${name} = ${run};`];
    const wire = sentLocal(name);
    return [
      `${indent}const ${wire} = ${run};`,
      ...(!whole || cx.answered?.read
        ? [`${indent}const ${name} = ${sent.domain?.(wire) ?? wire};`]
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
        const call = `${dispatch}(${WORK}, ${recordLiteral(st, sent)})`;
        const under = sent.keyed ? `${T.runSent}(${key}, () => ${call})` : call;
        const run = crosses
          ? `await ${ref(tsLocal(SEND_ON_DATABASE))}(${WORK}, ${JSON.stringify(sent.database)}, ${key}, (${WORK}) => ${under})`
          : `await ${under}`;
        const keyLine = `${indent}const ${key} = __sendBase + ${sep} + __sendPosition++;`;
        if (!st.result) return [...gate, keyLine, `${indent}${run};`];
        return [...gate, keyLine, ...bound(st.result.name, sent, run, indent)];
      }
      const call = `await ${dispatch}(${WORK}, ${recordLiteral(st, sent)})`;
      if (!st.result) return [...gate, `${indent}${call};`];
      return [...gate, ...bound(st.result.name, sent, call, indent)];
    },
  };
}
