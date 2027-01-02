// The page-primitive arguments an emitter reads in one written FORM only: a
// literal, or the bare name of a `state` field.  Any other expression there is
// read by nobody and dropped, so `loom.page-primitive-arg-form` refuses it.
//
// `test/language/type-system/walker-primitive-arg-forms.test.ts` holds the rows
// to the emitters' own readers (`stringNamed`, `boolNamed`, `numericNamed`).

export type PrimitiveArgForm =
  /** A whole-number literal in `[min, max]`. */
  | { readonly form: "int"; readonly min: number; readonly max?: number }
  /** `true` or `false`, written out. */
  | { readonly form: "bool" }
  /** A string literal. */
  | { readonly form: "string" }
  /** The bare name of a `state` field of the page or component. */
  | { readonly form: "state" }
  /** A whole number of columns, or a list of one to three (desktop, tablet, phone). */
  | { readonly form: "cols" }
  /** An action or a lambda; any other value does nothing. */
  | { readonly form: "handler" };

const STRING: PrimitiveArgForm = { form: "string" };
const BOOL: PrimitiveArgForm = { form: "bool" };
const STATE: PrimitiveArgForm = { form: "state" };
const count = (min: number, max?: number): PrimitiveArgForm => ({ form: "int", min, max });

/** primitive → argument → the one form it is read in. */
export const WALKER_PRIMITIVE_ARG_FORMS: Readonly<
  Record<string, Readonly<Record<string, PrimitiveArgForm>>>
> = {
  Container: { size: STRING },
  Grid: { cols: { form: "cols" } },
  Card: { variant: STRING, shadow: STRING },
  Paper: { padding: STRING },
  Section: { id: STRING },
  Sticky: { top: STRING },
  Field: { bind: STATE },
  NumberField: { bind: STATE },
  PasswordField: { bind: STATE },
  Toggle: { bind: STATE },
  MultilineField: { bind: STATE },
  SelectField: { bind: STATE, multiple: BOOL },
  DateField: { bind: STATE },
  DateRangeField: { from: STATE, to: STATE, before: STATE },
  FilterBar: { page: STATE },
  Loader: { size: STRING },
  Image: { decorative: BOOL },
  Avatar: { decorative: BOOL },
  Heading: { level: count(1, 6), size: STRING, weight: count(100, 900), gradient: STRING },
  Button: {
    variant: STRING,
    icon: STRING,
    iconSvg: STRING,
    iconPosition: STRING,
    emphasis: STRING,
    onClick: { form: "handler" },
  },
  Table: {
    onRowClick: { form: "handler" },
    pageSize: count(1),
    striped: BOOL,
    highlight: BOOL,
    sticky: BOOL,
    serverPaged: BOOL,
    page: STATE,
    sortKey: STATE,
    sortDir: STATE,
    filter: STATE,
  },
  DataGrid: { multiSort: BOOL, columnVisibility: BOOL, pageSize: count(1) },
  Column: { field: STRING, sortable: BOOL, filterable: BOOL },
  Money: { currency: STRING, decimals: count(0) },
  EnumBadge: { color: STRING },
  Alert: { color: STRING },
  ProvenanceInfo: { field: STRING },
  Skeleton: { count: count(1), height: count(1) },
  QueryView: { single: BOOL, paged: BOOL },
  Modal: { open: STATE },
  CodeBlock: { source: STRING, language: STRING },
  Icon: { name: STRING, svg: STRING, size: STRING, decorative: BOOL },
};
