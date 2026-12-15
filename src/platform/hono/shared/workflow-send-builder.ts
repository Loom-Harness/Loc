import { ref } from "../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../generator/_imports/ts.js";
import { DOMAIN_NAMES } from "../../../generator/_symbols/plan.js";
import type { WorkflowStmtTarget } from "../../../generator/_workflow/stmt-target.js";
import { renderTsType } from "../../../generator/typescript/render-expr.js";
import { variantTag } from "../../../ir/stdlib/unions.js";
import type {
  ExprIR,
  FieldIR,
  PayloadIR,
  TypeIR,
  WorkflowStmtIR,
} from "../../../ir/types/loom-ir.js";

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
  /** The TypeScript type of the handler's declared result, with each payload
   *  and error record spelled as its fields (node declares no type for them). */
  readonly resultTs?: string;
}

/** `t` as a TypeScript type in which a `payload` / `error` record is its own
 *  fields, inline: the dispatch answers the record as a plain tagged object. */
export function structuralResultTs(t: TypeIR, records: readonly PayloadIR[]): string {
  const own = (v: TypeIR): string | undefined => {
    if (v.kind !== "entity") return undefined;
    const rec = records.find((r) => r.name === v.name && !r.variants);
    return rec
      ? `{ ${rec.fields.map((f) => `${f.name}: ${structuralResultTs(f.type, records)}`).join("; ")} }`
      : undefined;
  };
  if (t.kind === "union")
    return `(${t.variants
      .map((v) => {
        const tag = JSON.stringify(variantTag(v));
        if (v.kind === "none") return `{ type: "none" }`;
        const inline = own(v);
        if (inline) return `({ type: ${tag} } & ${inline})`;
        if (v.kind === "entity" || v.kind === "valueobject")
          return `({ type: ${tag} } & ${renderTsType(v)})`;
        return `{ type: ${tag}; value: ${renderTsType(v)} }`;
      })
      .join(" | ")})`;
  return own(t) ?? renderTsType(t);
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
}

/** The `send` leaf of the Hono workflow statement target. */
export function honoSendLeaf(
  cx: SendRendering,
  renderArg: (e: ExprIR) => string,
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
      const call = `await ${dispatch}(${cx.body.handle}, ${cx.body.events}, ${recordLiteral(st, sent)}${user})`;
      if (!st.result) return [`${indent}${call};`];
      const name = DOMAIN_NAMES.ts.binding(st.result.name);
      const value = `(${call}) as unknown as ${sent.resultTs ?? renderTsType(st.result.type)}`;
      return [`${indent}const ${name} = ${value};`];
    },
  };
}
