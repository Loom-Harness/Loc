// InstanceView(of: <Api>.<instance read>) — the state fields of one workflow
// instance, one labelled row each, read once.
//
// The view is a composition of primitives the pack already draws: the
// `QueryView` ladder (loading, failed, missing, data) around a `Card` of
// `KeyValueRow`s, each value through the primitive a scaffolded detail page
// shows its type with.  The fields are those of the record the read answers
// (`WalkerModel.instanceRead`); how each shows is `instanceFieldKind`.
//
// A field the instance may lack shows the shared em-dash when it is absent.

import { instanceFieldKind } from "../../../ir/plan/instance-view.js";
import type { ExprIR, TypeIR } from "../../../ir/types/loom-ir.js";
import { findValueObjectInScope } from "../../../ir/util/reachable-types.js";
import { modelTextEntry } from "../../../util/model-text-key.js";
import { snake } from "../../../util/naming.js";
import { giveUp } from "../give-up.js";
import { localizedChromeText, localizedModelText } from "../i18n-emit.js";
import { renderPrimitive } from "../render-primitive.js";
import { namedArgValue, stringNamed } from "../shared/args.js";
import type { WalkContext } from "../walker-core.js";
import {
  emitExpr,
  extendLambdaParams,
  propagateChildFlags,
  styleAttr,
  testidAttr,
  walk,
} from "../walker-core.js";
import type { WalkerField, WalkerHome } from "../walker-model.js";

type Call = ExprIR & { kind: "call" };

/** The name the walk binds the loaded record under.  Not a Loom identifier, so
 *  no page parameter or state field can carry it. */
const RECORD = "$instance";

const STRING: TypeIR = { kind: "primitive", name: "string" };

const primitive = (name: string, args: [string | undefined, ExprIR][]): Call => ({
  kind: "call",
  callKind: "free",
  name,
  args: args.map(([, v]) => v),
  argNames: args.map(([n]) => n),
});

export function emitInstanceView(call: Call, ctx: WalkContext, depth: number): string {
  const of = namedArgValue(call, "of");
  if (!of) {
    return giveUp(
      ctx.target,
      "loom.page-primitive-arg-missing",
      "InstanceView: missing 'of:' instance read",
    );
  }
  const read =
    of.kind === "call" && of.callKind === "page-api-op"
      ? ctx.model.instanceRead(of.pageApiOp.operationId)
      : undefined;
  if (!read) {
    return giveUp(
      ctx.target,
      "loom.ui-instance-view-of",
      "InstanceView: 'of:' is not a read of a workflow instance",
    );
  }
  const queryExpr = emitExpr(of, ctx);
  const testid = stringNamed(call, "testid") ?? `${snake(read.workflow)}-instance`;
  ctx.collectedTestids.add(testid);
  const child: WalkContext = {
    ...ctx,
    lambdaParams: extendLambdaParams(ctx, RECORD, `${queryExpr}.data`),
  };
  const record: ExprIR = { kind: "ref", name: RECORD, refKind: "lambda" };
  const rows = fieldRows(read.workflow, read.fields, record, read.home, testid, child, depth + 3);
  propagateChildFlags(ctx, child);

  const closeIndent = "  ".repeat(depth);
  const indent = "  ".repeat(depth + 1);
  const branchIndent = "  ".repeat(depth + 2);
  const alert = (name: string, color: string | undefined): string =>
    renderPrimitive(ctx, "primitive-alert", {
      message: localizedChromeText(ctx, name),
      hasColor: color !== undefined,
      color: color ?? "red",
      hasTitle: false,
      testidAttr: "",
      styleAttr: "",
    });
  return renderPrimitive(ctx, "primitive-query-view", {
    queryExpr,
    loadingJsx: walk(
      primitive("Skeleton", [["count", { kind: "literal", lit: "int", value: "3" }]]),
      ctx,
      depth + 2,
      "value",
    ),
    errorJsx: alert("instanceLoadFailed", undefined),
    emptyJsx: alert("instanceMissing", "yellow"),
    dataJsx: renderPrimitive(ctx, "primitive-card", {
      hasTitle: false,
      hasContent: rows.length > 0,
      contentJsx: rows.join(`\n${"  ".repeat(depth + 3)}`),
      indent: "  ".repeat(depth + 3),
      closeIndent: branchIndent,
      testidAttr: testidAttr(call, ctx) || ` data-testid="${testid}"`,
      styleAttr: styleAttr(call, ctx),
    }),
    single: true,
    paged: false,
    indent,
    branchIndent,
    closeIndent,
    testidAttr: "",
    styleAttr: "",
  });
}

/** One `KeyValueRow` per shown field of `owner`, read off `receiver`. */
function fieldRows(
  owner: string,
  fields: readonly WalkerField[],
  receiver: ExprIR,
  home: WalkerHome,
  testid: string,
  ctx: WalkContext,
  depth: number,
): string[] {
  return fields.flatMap((f) => {
    const id = `${testid}-${snake(f.name)}`;
    const cell = fieldCell(f, receiver, home, id, ctx, depth + 1);
    if (cell === undefined) return [];
    ctx.collectedTestids.add(id);
    const { key, defaultText } = modelTextEntry({
      ctx: ctx.model.modelTextOwner(owner, home),
      type: owner,
      facet: "field",
      member: f.name,
    });
    const label = localizedModelText(ctx, key, defaultText);
    return [
      renderPrimitive(ctx, "primitive-key-value-row", {
        label: ctx.target.renderInterpolation(label, STRING),
        labelAttr: ctx.target.renderAttrBinding("label", label),
        childJsx: cell,
        closeIndent: "  ".repeat(depth),
        testidAttr: ` data-testid="${id}"`,
        styleAttr: "",
      }),
    ];
  });
}

/** A field's value, or undefined for one that is not shown. */
function fieldCell(
  f: WalkerField,
  receiver: ExprIR,
  home: WalkerHome,
  testid: string,
  ctx: WalkContext,
  depth: number,
): string | undefined {
  const kind = instanceFieldKind(f.type);
  if (!kind) return undefined;
  const type = f.type.kind === "optional" ? f.type.inner : f.type;
  // Read inside the absence guard below, so the value is typed as present.
  const value: ExprIR = {
    kind: "member",
    receiver,
    member: f.name,
    receiverType: { kind: "entity", name: RECORD, declKind: "synthetic" },
    memberType: type,
  };
  const show = (name: string, args: [string | undefined, ExprIR][] = [[undefined, value]]) =>
    walk(primitive(name, args), ctx, depth, "value");
  const cell = ((): string => {
    switch (kind.kind) {
      case "idLink":
        // Only an aggregate the ui reaches has a page to link to: the
        // principal's id and an abstract base's show as text.
        return ctx.aggregatesByName.has(kind.target)
          ? show("IdLink", [
              [undefined, value],
              ["of", { kind: "ref", name: kind.target, refKind: "unknown" }],
            ])
          : show("Text");
      case "enum":
        return show("EnumBadge");
      case "money":
        return show("Money");
      case "date":
        return show("DateDisplay");
      case "file":
        return show("FileLink");
      case "bool": {
        const word = (v: string): ExprIR => ({ kind: "literal", lit: "string", value: v });
        return show("Text", [
          // biome-ignore lint/suspicious/noThenProperty: `then` is the ternary node's field name.
          [undefined, { kind: "ternary", cond: value, then: word("Yes"), otherwise: word("No") }],
        ]);
      }
      case "json":
        return ctx.target.renderInterpolation(`JSON.stringify(${emitExpr(value, ctx)})`, STRING);
      case "valueObject":
        return fieldRows(
          kind.name,
          (findValueObjectInScope(home, kind.name)?.fields ?? []).map((x) => ({
            name: x.name,
            type: x.type,
            optional: x.optional || x.type.kind === "optional",
          })),
          value,
          home,
          testid,
          ctx,
          depth,
        ).join(`\n${"  ".repeat(depth)}`);
      default:
        return show("Text");
    }
  })();
  if (!f.optional) return cell;
  const present = kind.kind === "valueObject" ? (ctx.target.wrapMultiRoot?.(cell) ?? cell) : cell;
  return ctx.target.renderConditionalChild(
    `${emitExpr(value, ctx)} != null`,
    kind.kind === "json" ? `<span>${present}</span>` : present,
    `<span>${ctx.target.escapeText("—")}</span>`,
    depth,
  );
}
