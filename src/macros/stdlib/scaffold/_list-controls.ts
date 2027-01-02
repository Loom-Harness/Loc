// The search box and the filters of a generated list page, from the `query` record of the
// list: one control per field that may be left out, whoever wrote the record.
//
//   query ListTasks { q: string?  status: Status[]?  dueFrom: datetime?  dueBefore: datetime? }
//   → FilterBar { page: pageNum, Field { "Search", bind: q }, SelectField { … }, DateRangeField { … } }
//
// A field no control can write is not offered, and the page leaves it out of its call: a
// value object, a list of texts, a moment in time on its own.  Neither is one over a field
// of the aggregate that not every reader is shown.

import { contextMembers } from "../../../language/builtin-libraries.js";
import {
  type Aggregate,
  type BoundedContext,
  type EnumDecl,
  isPayloadDecl,
  type PayloadDecl,
  type Property,
} from "../../../language/generated/ast.js";
import { APP_PARAMS } from "../../../util/app-params.js";
import { rangeParams, SEARCH_PARAM } from "../../../util/list-filters.js";
import { humanize } from "../../../util/naming.js";
import { pagingControl } from "../../../util/paging-controls.js";
import {
  boolLit,
  callExpr,
  type Expression,
  modelTextExpr,
  nameRefExpr,
  type StateFieldSpec,
  stringLit,
} from "../../api/index.js";
import { listHandlerName, queryRecordName } from "./_handlers-shared.js";
import {
  enumNamed,
  fieldsOf,
  type ListParam,
  scaffoldedListParams,
  withheld,
} from "./_list-filters.js";

interface Control {
  /** What it is about: a field of the record, or the one a range spans. */
  readonly name: string;
  /** The primitive, its label and its bindings. */
  readonly primitive: string;
  readonly label: Expression;
  readonly entries: { name: string; value: Expression }[];
  /** The record's fields it writes. */
  readonly fields: readonly ListParam[];
}

export interface ListControls {
  /** The states the controls write, one per field of the record they stand for, each
   *  with the enum it is of. */
  readonly states: readonly (ListParam & { readonly enum?: EnumDecl | undefined })[];
  /** The `FilterBar`, for a page whose list is on the page number `pageState`. */
  bar(pageState: string, slug: string): Expression;
}

/** `costFrom` as a label: "Cost from". */
const words = (name: string): string =>
  humanize(name).replace(/ (From|To|Before)$/, (end) => end.toLowerCase());

const primitiveOf = (f: ListParam): string | undefined =>
  f.type.base.$type === "PrimitiveType" ? f.type.base.name : undefined;

const NUMBERS: ReadonlySet<string> = new Set(["int", "long", "decimal", "money"]);
const bind = (name: string, field: ListParam): { name: string; value: Expression } => ({
  name,
  value: nameRefExpr(field.name),
});

/** The fields of the record the list of `agg` is asked with: the one that stands in the
 *  context, or the one `has handlers` is about to write. */
function listFields(agg: Aggregate, ctx: BoundedContext): readonly ListParam[] {
  const name = queryRecordName(listHandlerName(agg, ctx));
  const record = contextMembers(ctx).find(
    (m): m is PayloadDecl => isPayloadDecl(m) && m.kind === "query" && m.name === name,
  );
  return (
    record?.fields.map((f) => ({ name: String(f.name), type: f.type })) ??
    scaffoldedListParams(agg, ctx)
  );
}

/** The controls of the list of `agg`, `undefined` where its record asks for nothing. */
export function listControls(agg: Aggregate, ctx: BoundedContext): ListControls | undefined {
  const own = fieldsOf(agg);
  const asked = new Map(
    listFields(agg, ctx)
      .filter((f) => f.type.optional && !pagingControl(f.name))
      .map((f) => [f.name, f] as const),
  );
  /** The aggregate's field that `name` is about: itself, or the one it is an end of. */
  const about = (name: string): Property | undefined =>
    own.get(name) ?? own.get(name.replace(/(From|To|Before)$/, ""));
  const labelOf = (name: string): Expression =>
    own.has(name)
      ? modelTextExpr("label", [agg.name, name])
      : stringLit(name === SEARCH_PARAM ? "Search" : words(name));

  const controls: Control[] = [];
  const paired = new Set<ListParam>();
  for (const [name, field] of asked) {
    const source = about(name);
    if (paired.has(field) || (source && withheld(source))) continue;
    const control = (primitive: string, ...more: Control["entries"]): void => {
      controls.push({
        name,
        primitive,
        label: labelOf(name),
        entries: [bind("bind", field), ...more],
        fields: [field],
      });
    };
    const type = primitiveOf(field);
    const list = !!field.type.array;
    if (type === undefined) {
      // The type of a field the macro made stands nowhere yet: its source's is asked.
      const { base } = (field.of ?? field).type;
      if (base.$type === "IdType" || (base.$type === "NamedType" && enumNamed(base)))
        control("SelectField", ...(list ? [{ name: "multiple", value: boolLit(true) }] : []));
      continue;
    }
    if (list) continue;
    const base = name.endsWith("From") ? name.slice(0, -"From".length) : undefined;
    const upper = base === undefined ? undefined : rangeParams(base, type)[1];
    const end = upper === undefined ? undefined : asked.get(upper);
    if ((type === "date" || type === "datetime") && end && primitiveOf(end) === type) {
      paired.add(end);
      controls.push({
        name: base!,
        primitive: "DateRangeField",
        label: labelOf(base!),
        entries: [bind("from", field), bind(type === "datetime" ? "before" : "to", end)],
        fields: [field, end],
      });
    } else if (type === "string") control("Field");
    else if (type === "bool") control("SelectField");
    else if (type === "date") control("DateField");
    else if (NUMBERS.has(type)) control("NumberField");
  }
  if (controls.length === 0) return undefined;
  return {
    states: controls.flatMap((c) =>
      c.fields.map((f) => {
        const { base } = (f.of ?? f).type;
        return { ...f, enum: (base.$type === "NamedType" && enumNamed(base)) || undefined };
      }),
    ),
    bar: (pageState, slug) =>
      callExpr("FilterBar", [
        { name: "page", value: nameRefExpr(pageState) },
        ...controls.map((c) => ({
          value: callExpr(c.primitive, [
            { value: c.label },
            ...c.entries,
            { name: "testid", value: stringLit(`${slug}-filter-${c.name}`) },
          ]),
        })),
        { name: "testid", value: stringLit(`${slug}-filters`) },
      ]),
  };
}

/** Whether the address may hold the state `spec` under its own name. */
export const fitsAddress = (spec: StateFieldSpec): boolean => !APP_PARAMS.has(spec.name);
