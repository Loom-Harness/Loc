// MVU projection — Model / Msg / init / update from a page's `state {}` +
// named `action`s (fable-elmish-frontend.md §2/§3b).  This is a direct emit,
// NOT a synthesis: one `Model` field per state cell, one `Msg` case per
// action, one `update` arm per action body.  No gensym.

import type { ActionIR, ExprIR, StateFieldIR, StoreIR } from "../../ir/types/loom-ir.js";
import { typeIsFile } from "../../ir/util/file-field.js";
import { snake, upperFirst } from "../../util/naming.js";
import { clientPrefillSource } from "../_frontend/client-prefill.js";
import { FELIZ_ACTION_TOAST, FELIZ_REFUSAL_TOAST, felizRouteSegments } from "./feliz-target.js";
import {
  type FsExprCtx,
  ROUTE_ID_FROM_MODEL,
  ROUTE_ID_FROM_URL,
  renderFsExpr,
  storeModelField,
  storeMsgCase,
} from "./fs-expr.js";
import { fsIdent } from "./fs-ident.js";
import { fsZeroValue, typeToFs } from "./type-fs.js";
import type {
  FelizAction,
  FelizAsyncEffect,
  FelizBoundState,
  FelizFieldArray,
  FelizFileUpload,
  FelizForm,
  FelizMutation,
  FelizOperationForm,
  FelizRead,
  FelizSubmit,
  FelizWorkflowForm,
  FormRecord,
} from "./wire.js";
import {
  actionThenDoneMsg,
  actionThenMsg,
  byIdFieldName,
  fileSelectMsg,
  fileUploadedMsg,
  formFileSelectMsg,
  formFileUploadedMsg,
  formHasFieldErrors,
  formOpenField,
  formPendingField,
  formServerField,
  formToggleMsg,
  formTouchedField,
  formTouchMsg,
  ifMatchVersionExpr,
  opHasForm,
  pagedReadCmd,
  readLoadedType,
  refetchMsgCase,
  wfHasForm,
  workflowResultType,
} from "./wire.js";

/** The F# Model type for a `state {}` field.  A `File`-typed field holds the
 *  uploaded reference (`FileRef option`, `None` before/when cleared) — the
 *  standalone `FileUpload(bind:)` writes it via the upload result Msg — not the
 *  `string` that `typeToFs` would spell for the passive `File` leaf. */
function stateFieldFsType(f: StateFieldIR): string {
  return typeIsFile(f.type) ? "FileRef option" : typeToFs(f.type);
}

/** The F# init value for a `state {}` field with no `= <init>` — `None` for a
 *  `File` field (its `FileRef option` starts empty), else the type's zero. */
function stateFieldZero(f: StateFieldIR): string {
  return typeIsFile(f.type) ? "None" : fsZeroValue(f.type);
}

/** Msg case name for an action (`inc` → `Inc`, `setCustomer` → `SetCustomer`). */
export function msgCase(action: string): string {
  return upperFirst(action);
}

/** Coerce a numeric-literal `state` init to an F# `decimal` literal when the
 *  field is `money`/`decimal`.  A DSL `price: money = 0` renders the init as the
 *  bare int `0`, which F# then implicitly converts `int → decimal` — a
 *  conversion Fable rejects (`op_Implicit not supported`).  Suffixing `m`
 *  (`0` → `0m`, `9.99` → `9.99m`) makes it a decimal literal outright.  Only
 *  touches a plain numeric literal; any other init expression is left as-is. */
function decimalLit(rendered: string, type: StateFieldIR["type"]): string {
  if (typeToFs(type) !== "decimal") return rendered;
  return /^-?\d+(\.\d+)?$/.test(rendered) ? `${rendered}m` : rendered;
}

/** A `state {}` initialiser in its field's F# type.  An OPTIONAL field
 *  (`present: money? = money("10.0")`) is an F# `option`, so a present value is
 *  `Some (…)` — the bare value (`10.0m` for a `decimal option`) is a type error.
 *  The `null` literal already renders as `None`.  The decimal-literal coercion
 *  applies to the inner type. */
function optionalInit(f: StateFieldIR, rendered: string): string {
  if (f.type.kind !== "optional") return decimalLit(rendered, f.type);
  const init = f.init;
  if (init?.kind === "literal" && init.lit === "null") return rendered;
  return `Some (${decimalLit(rendered, f.type.inner)})`;
}

/** The `Set<Field>` Msg case a two-way-bound input contributes.  A `bool` state
 *  (a `Toggle` / controlled `Modal`) carries the bool directly; every other
 *  state (`Field`/`NumberField`/`SelectField`/…) carries the raw input `string`
 *  and the update arm converts it to the field's type. */
function boundSetMsg(b: FelizBoundState): string {
  const fs = typeToFs(b.type);
  // An ARRAY-typed binding is not a text input — it is `DataGrid(selection:)`,
  // which reports a whole `string list`.  Carrying it as a raw `string` would
  // not typecheck against the Model field.
  const payload = b.type.kind === "array" ? fs : fs === "bool" ? "bool" : "string";
  return `  | Set${upperFirst(b.name)} of ${payload}`;
}

/** The `update` arm a two-way-bound input contributes — assign the Model field
 *  from the dispatched value, converting the raw input `string` to the field's
 *  type (a bad/partial number parses to the zero value, never throwing).
 *
 *  `refetch` names the server-paged read this field is a CONTROL for (a
 *  scaffolded list's `pageNum`/`sortKey`/`sortDir`): the arm then binds the
 *  updated model first and fires the read off THAT, so the request carries the
 *  new page/sort rather than the one it just replaced. */
function boundSetArm(b: FelizBoundState, refetch?: FelizRead): string {
  const field = upperFirst(b.name);
  const fs = typeToFs(b.type);
  const conv =
    b.type.kind === "array" || fs === "bool"
      ? "v"
      : fs === "int"
        ? "(match System.Int32.TryParse v with | true, n -> n | _ -> 0)"
        : // A `long` state cell is an F# `int64` (`type-fs.ts`), so the raw
          // input string parses through Int64 — `Int32.TryParse` would refuse
          // every value past 2^31 that a `long` exists to hold, and the `int`
          // result would not typecheck against the `int64` Model field.
          fs === "int64"
          ? "(match System.Int64.TryParse v with | true, n -> n | _ -> 0L)"
          : fs === "decimal"
            ? "(match System.Decimal.TryParse v with | true, n -> n | _ -> 0m)"
            : "v";
  if (refetch) {
    return `  | Set${field} v -> let __nextModel = { model with ${field} = ${conv} } in __nextModel, ${pagedReadCmd(refetch, "__nextModel")}`;
  }
  return `  | Set${field} v -> { model with ${field} = ${conv} }, Cmd.none`;
}

/** Model field name → the server-paged read it controls, so `boundSetArm` can
 *  turn that field's setter into a refetch.  Built from the reads rather than
 *  passed in, so a control can never be wired to a read that isn't paged.
 *
 *  The SORT KEY is deliberately absent.  A sortable header dispatches the
 *  direction LAST on both of its branches — `SetSortDir` alone when re-clicking
 *  the active column, and `SetSortKey` then `SetSortDir "asc"` when selecting a
 *  new one (`renderSortableHeader`, pinned by `table-controls.test.ts`).  So
 *  refetching on the key as well would fire TWO requests for one click, with a
 *  window where they are in flight carrying different sorts and the later
 *  ARRIVAL — not the later request — wins.  Riding the direction arm gives
 *  exactly one request per user action. */
function refetchByControlField(reads: readonly FelizRead[]): Map<string, FelizRead> {
  const m = new Map<string, FelizRead>();
  for (const r of reads) {
    const c = r.paging?.controls;
    if (!c) continue;
    for (const f of [c.pageField, c.sortDirField]) m.set(f, r);
  }
  return m;
}

/** The `Msg` cases a form's FLAT fields contribute.  A typeable field carries
 *  its raw input `string` (`Set<Form><Field> of string`); a `File` field is not
 *  typed at all, so it carries the PICKED browser file and, separately, the
 *  upload RESULT — the same two-Msg shape a standalone `FileUpload(bind:)` uses,
 *  scoped to the form cell.  Shared by create / operation / workflow forms so
 *  the three can't drift. */
function formFieldMsgs(f: FormRecord): string[] {
  return f.fields.flatMap((fld) =>
    fld.inputKind === "file"
      ? [
          `  | ${formFileSelectMsg(f.formType, fld.wireName)} of Browser.Types.File`,
          `  | ${formFileUploadedMsg(f.formType, fld.wireName)} of Result<FileRef, string>`,
        ]
      : [`  | ${fld.setMsg} of string`],
  );
}

/** The `update` arms a form's FLAT fields contribute — a functional record
 *  update per typeable field, and for a `File` field the upload pair: the pick
 *  fires the multipart `Cmd` (`Api.uploadFile` → POST /files) and the result
 *  writes `Some fileRef` into the form cell (an error leaves the cell as it was,
 *  so the required-guard keeps the submit disabled). */
function formFieldSetterArms(f: FormRecord): string[] {
  return f.fields.flatMap((fld) => {
    const set = (v: string): string =>
      `{ model with ${f.formField} = { model.${f.formField} with ${fld.fsName} = ${v} } }, Cmd.none`;
    if (fld.inputKind !== "file") return [`  | ${fld.setMsg} v -> ${set("v")}`];
    const pick = formFileSelectMsg(f.formType, fld.wireName);
    const done = formFileUploadedMsg(f.formType, fld.wireName);
    return [
      `  | ${pick} file -> model, Cmd.OfAsync.perform Api.uploadFile file ${done}`,
      `  | ${done} (Ok fileRef) -> ${set("Some fileRef")}`,
      `  | ${done} (Error _) -> model, Cmd.none`,
    ];
  });
}

/** The `Msg` cases a form's dynamic-row fields contribute — an `Add`/`Remove of
 *  int` per array plus one indexed `Set … of int * string` per row sub-field. */
function fieldArrayMsgs(f: FormRecord): string[] {
  return f.fieldArrays.flatMap((fa) => [
    `  | ${fa.addMsg}`,
    `  | ${fa.removeMsg} of int`,
    ...fa.rowFields.map((rf) => `  | ${rf.setMsg} of int * string`),
  ]);
}

/** The `update` arms a form's dynamic-row fields contribute — append an empty
 *  row, remove a row by index (`List.indexed`/filter/`snd`), and set one row
 *  sub-field at an index (`List.mapi`).  `formField` is the Model field holding
 *  the form record. */
function fieldArrayUpdateArms(f: FormRecord): string[] {
  const acc = `model.${f.formField}.`;
  const withForm = (listExpr: string, fa: FelizFieldArray): string =>
    `{ model with ${f.formField} = { model.${f.formField} with ${fa.fieldName} = ${listExpr} } }, Cmd.none`;
  return f.fieldArrays.flatMap((fa) => [
    `  | ${fa.addMsg} -> ${withForm(`${acc}${fa.fieldName} @ [ ${fa.emptyRowBinding} ]`, fa)}`,
    `  | ${fa.removeMsg} i -> ${withForm(
      `${acc}${fa.fieldName} |> List.indexed |> List.filter (fun (j, _) -> j <> i) |> List.map snd`,
      fa,
    )}`,
    ...fa.rowFields.map(
      (rf) =>
        `  | ${rf.setMsg} (i, v) -> ${withForm(
          `${acc}${fa.fieldName} |> List.mapi (fun j row -> if j = i then { row with ${rf.fsName} = v } else row)`,
          fa,
        )}`,
    ),
  ]);
}

/** The `Model` record type declaration — one field per state cell, plus one
 *  `Remote<'T>` field per api read (its loading/error/loaded envelope).  When
 *  `routed`, a `CurrentPage: Page` field leads (multi-page routing). */
export function renderModel(
  state: readonly StateFieldIR[],
  reads: readonly FelizRead[] = [],
  routed = false,
  forms: readonly FormRecord[] = [],
  authUi = false,
  /** UI-gate mode (D-AUTH-OIDC): a page carries `requires`, so the verified
   *  session claims are decoded + held on the Model for a gated view to test. */
  pageGate = false,
  /** Two or more locales ship: the Model carries the active locale, so a
   *  switch (a `LocaleChanged` message) changes it and re-renders every view. */
  locale = false,
  /** Every submit-capable form (record-less ones included): each carries a
   *  `Pending` flag, and a record-less one its own `Server` cell. */
  submits: readonly FelizSubmit[] = [],
): string {
  const fields = [
    ...(locale ? ["    Locale: string"] : []),
    ...(authUi ? ["    Session: SessionState"] : []),
    ...(pageGate ? ["    CurrentUser: CurrentUser option"] : []),
    ...(routed ? ["    CurrentPage: Page"] : []),
    ...state.map((f) => `    ${upperFirst(f.name)}: ${stateFieldFsType(f)}`),
    ...reads.flatMap((r) => [
      `    ${r.field}: Remote<${r.resultType}>`,
      // A server-paged read carries the envelope's page metadata in a SIBLING
      // `PageMeta` record, so the list field stays a plain `'T list` for
      // `View.idOptions` and the realtime refetch (M-T2.6 Feliz leg).
      ...(r.paging ? [`    ${r.paging.metaField}: PageMeta`] : []),
    ]),
    ...forms.flatMap((f) => [
      `    ${f.formField}: ${f.formType}`,
      // The set of field names the user has blurred — gates each inline error so
      // an untouched field stays quiet (react-hook-form's onTouched behaviour).
      ...(formHasFieldErrors(f) ? [`    ${formTouchedField(f.formField)}: Set<string>`] : []),
      // The form's last rejected submit, decoded — rendered at the fields its
      // JSON pointers name, the rest above the submit.
      `    ${formServerField(f.formField)}: ServerErrors`,
    ]),
    ...submits.flatMap((f) => [
      `    ${formPendingField(f.formField)}: bool`,
      ...(f.hasRecord ? [] : [`    ${formServerField(f.formField)}: ServerErrors`]),
      ...(f.hasOpen ? [`    ${formOpenField(f.formField)}: bool`] : []),
    ]),
  ];
  if (fields.length === 0) return "type Model = { Unit: unit }";
  return `type Model =\n  {\n${fields.join("\n")}\n  }`;
}

/** Whether any read fires from a page-entry arm — a byId read, or a list read a
 *  routed page hosts.  Under a non-routed ui nothing is page-entry. */
function hasPageEntryReads(reads: readonly FelizRead[], routed: boolean): boolean {
  return routed && reads.some((r) => r.single || (r.hostPages?.length ?? 0) > 0);
}

/** A routed list read with no hosting page (or any read of a non-routed ui)
 *  fires eagerly: from `init`, or once the session resolves under an auth gate. */
function eagerReads(reads: readonly FelizRead[], routed: boolean): FelizRead[] {
  return reads.filter((r) => !r.single && (!routed || (r.hostPages?.length ?? 0) === 0));
}

/** The `Cmd` that (re-)issues a list read from a model expression. */
function listReadCmd(r: FelizRead, modelExpr: string): string {
  return r.paging?.controls
    ? pagedReadCmd(r, modelExpr)
    : `Cmd.OfAsync.perform Api.${r.apiFn} () ${r.msgCase}`;
}

/** `Cmd.none`, the lone command, or a `Cmd.batch` of several. */
function batchCmds(cmds: readonly string[]): string {
  return cmds.length === 0
    ? "Cmd.none"
    : cmds.length === 1
      ? cmds[0]!
      : `Cmd.batch [ ${cmds.join("; ")} ]`;
}

/** The commands that run when the app is first allowed to talk to the backend:
 *  the eager list reads plus the entry reads of the page the URL names.  Fired
 *  from `init`, or from the session probe's result under an auth gate. */
function startupCmds(
  reads: readonly FelizRead[],
  routed: boolean,
  modelExpr: string,
  pageExpr: string,
): string[] {
  return [
    ...eagerReads(reads, routed).map((r) => listReadCmd(r, modelExpr)),
    ...(hasPageEntryReads(reads, routed) ? [`pageCmd ${modelExpr} ${pageExpr}`] : []),
  ];
}

/** The page-entry `Cmd` dispatcher — one arm per hosting `Page` case, firing
 *  every read that case needs when its route is ENTERED: a byId read keyed off
 *  the route `id` bound by the case, plus each list read the page's view names
 *  (so a list loads on its own page, off the model's CURRENT page/sort state,
 *  and is fresh after SPA navigation rather than fetched once at `init`).
 *  Emitted only when such reads exist; returns "".
 *
 *      let pageCmd (model: Model) (page: Page) : Cmd<Msg> =
 *        match page with
 *        | ProductDetail id -> Cmd.OfAsync.perform Api.productById id ProductByIdLoaded
 *        | ProductList -> Cmd.OfAsync.perform (fun () -> Api.allProducts …) () AllProductsLoaded
 *        | _ -> Cmd.none
 */
export function renderPageCmd(reads: readonly FelizRead[] = []): string {
  // Two page-entry reads can share ONE hosting `Page` case — a detail page's
  // byId read plus its entity-history read, or a list beside a select's option
  // source.  One arm per CASE, batching the fetches: a second `| OrderDetail id
  // ->` arm would be unreachable (FS0026) and its fetch would silently never
  // fire.  A lone read keeps the unbatched arm.
  const byCase = new Map<string, { binder: string; cmds: string[] }>();
  const armFor = (pageCase: string, binder: string): { binder: string; cmds: string[] } => {
    let arm = byCase.get(pageCase);
    if (!arm) {
      arm = { binder, cmds: [] };
      byCase.set(pageCase, arm);
    }
    // A byId read binds the route id by name; a list-only case ignores it.
    if (binder === " id") arm.binder = binder;
    return arm;
  };
  const ignored = (n: number): string =>
    n === 0 ? "" : n === 1 ? " _" : ` (${Array.from({ length: n }, () => "_").join(", ")})`;
  for (const r of reads) {
    if (r.single) {
      armFor(r.pageCase ?? "", " id").cmds.push(
        `Cmd.OfAsync.perform Api.${r.apiFn} id ${r.msgCase}`,
      );
      continue;
    }
    for (const h of r.hostPages ?? [])
      armFor(h.pageCase, ignored(h.paramCount)).cmds.push(listReadCmd(r, "model"));
  }
  if (byCase.size === 0) return "";
  const arms = [...byCase.entries()].map(
    ([pageCase, { binder, cmds }]) => `  | ${pageCase}${binder} -> ${batchCmds(cmds)}`,
  );
  return `let pageCmd (model: Model) (page: Page) : Cmd<Msg> =\n  match page with\n${arms.join("\n")}\n  | _ -> Cmd.none`;
}

/** The Model function seeding every create form's client-prefilled cells
 *  (`FormPrefill.client`, D-FORM-PREFILL) — `now()` from the clock, a
 *  `currentUser` expression from the session claims on the Model — applied
 *  when the form opens: at `init`, when the session arrives, and on every
 *  navigation.  A session cell is seeded only where the Model carries the
 *  claims (`pageGate`); otherwise it keeps its zero.  Undefined when no form
 *  has a client-prefilled cell. */
function renderClientPrefill(forms: readonly FormRecord[], pageGate: boolean): string | undefined {
  const ctx: FsExprCtx = { stateNames: new Set(), locals: new Set(), modelExpr: "model" };
  const updates = forms.flatMap((f) => {
    const cells = f.fields.flatMap((fld) => {
      const p = fld.clientPrefill;
      if (!p) return [];
      if (clientPrefillSource(p.expr) === "clock") {
        return [`${fld.fsName} = ${fsClockText(p.kind)}`];
      }
      if (!pageGate) return [];
      const read = renderFsExpr(p.expr, ctx);
      return [`${fld.fsName} = ${p.kind === "string" ? read : `string ${read}`}`];
    });
    return cells.length === 0
      ? []
      : [`      ${f.formField} = { model.${f.formField} with ${cells.join("; ")} }`];
  });
  if (updates.length === 0) return undefined;
  return [
    "/// The values a create form computes when it opens: the clock, and the",
    "/// session's claims.  An untouched value is sent as shown.",
    `let ${CLIENT_PREFILL_FN} (model: Model) : Model =`,
    "  { model with",
    ...updates,
    "  }",
  ].join("\n");
}

/** The F# function {@link renderClientPrefill} emits. */
const CLIENT_PREFILL_FN = "prefillOpenedForms";

/** `now()` as the text a cell of form `kind` holds: a `datetime-local` input's
 *  `yyyy-MM-ddTHH:mm`, a `date` input's `yyyy-MM-dd`, in the browser's local
 *  time. */
function fsClockText(kind: string): string {
  const n = "(let __now = System.DateTime.Now in ";
  if (kind === "datetime") {
    return `${n}sprintf "%04d-%02d-%02dT%02d:%02d" __now.Year __now.Month __now.Day __now.Hour __now.Minute)`;
  }
  if (kind === "date") return `${n}sprintf "%04d-%02d-%02d" __now.Year __now.Month __now.Day)`;
  return `System.DateTime.Now.ToString("o")`;
}

/** `let init () = { … }, <Cmd>` — every read field starts `Loading`.  List reads
 *  fire their fetch `Cmd` at init; byId reads instead fire via `pageCmd` (so a
 *  detail page loads on entry, not eagerly).  When `routed`, the initial
 *  `CurrentPage` is parsed from the current URL — bound to a `let page` when
 *  there is a `pageCmd` to feed it. */
export function renderInit(
  state: readonly StateFieldIR[],
  reads: readonly FelizRead[] = [],
  routed = false,
  forms: readonly FormRecord[] = [],
  authUi = false,
  pageGate = false,
  /** Model-field name → an init expression that REPLACES the field's declared
   *  initializer.  Fed by the store-persistence layer (`persist: local|session|
   *  url`), which seeds a persisted store field from its backing store instead
   *  of from the `.ddd` default — the Feliz answer to Zustand's `persist`
   *  hydration.  Empty on every other app, so their `init` is byte-identical. */
  initOverrides: ReadonlyMap<string, string> = new Map(),
  /** Per component `state {}` cell (IR identity) whose initializer reads a
   *  component param: the param values `init` substitutes, or `null` when the
   *  component is deferred (the cell seeds its type's zero) —
   *  `component-state-init.ts`.  Empty on every other app (byte-identical). */
  componentParamValues: ReadonlyMap<StateFieldIR, ReadonlyMap<string, string> | null> = new Map(),
  /** The ui ships the `I18n` module (model text renders through it). */
  i18n = false,
  /** Two or more locales ship: seed `Model.Locale` from the negotiated locale. */
  locale = false,
  /** Every submit-capable form — seeds each `Pending` flag (and a record-less
   *  form's `Server` cell). */
  submits: readonly FelizSubmit[] = [],
): string {
  const i18nFlag: Pick<FsExprCtx, "i18n"> = i18n ? { i18n: true } : {};
  const hasPageCmd = hasPageEntryReads(reads, routed);
  const inits = [
    ...(locale ? ["      Locale = I18n.getLocale ()"] : []),
    ...(authUi ? ["      Session = Checking"] : []),
    ...(pageGate ? ["      CurrentUser = None"] : []),
    ...(routed
      ? [
          hasPageCmd
            ? "      CurrentPage = page"
            : "      CurrentPage = parseUrl (Router.currentPath ())",
        ]
      : []),
    ...state.map((f) => {
      // `init` has no `model` yet, so a state initialiser that reads the route
      // `id` re-parses the current URL — the same source `CurrentPage` is seeded
      // from two lines up.
      const paramValues = componentParamValues.get(f);
      const ctx: FsExprCtx = {
        stateNames: new Set(),
        locals: new Set(),
        ...(routed ? { routeId: ROUTE_ID_FROM_URL } : {}),
        ...(paramValues ? { paramValues } : {}),
        ...i18nFlag,
      };
      const modelField = upperFirst(f.name);
      // A persisted store field hydrates from its backing store; the declared
      // `= <init>` becomes the FALLBACK inside the loader, not the seed here.
      const override = initOverrides.get(modelField);
      // A deferred component's param-reading cell (`null`) has no init-time
      // value; nothing renders or dispatches to it, so it seeds the zero.
      const v =
        override ??
        (f.init && paramValues !== null
          ? optionalInit(f, renderFsExpr(f.init, ctx))
          : stateFieldZero(f));
      return `      ${modelField} = ${v}`;
    }),
    ...reads.flatMap((r) => [
      `      ${r.field} = Loading`,
      // `TotalPages = 1`, not 0: the pager labels "Page 1 of N" before the first
      // response lands, and `Next` must not be enabled against an unknown count.
      // The ROW count seeds at 0 instead — "0 results" until the rows arrive is
      // true of the empty list beside it; "1 result" would not be.  `Page` seeds
      // at the 1-based first page, `PageSize` at 0 (unknown until the server says).
      ...(r.paging
        ? [`      ${r.paging.metaField} = { Page = 1; PageSize = 0; Total = 0; TotalPages = 1 }`]
        : []),
    ]),
    ...forms.flatMap((f) => [
      `      ${f.formField} = ${f.emptyBinding}`,
      ...(formHasFieldErrors(f) ? [`      ${formTouchedField(f.formField)} = Set.empty`] : []),
      `      ${formServerField(f.formField)} = ServerErrors.empty`,
    ]),
    ...submits.flatMap((f) => [
      `      ${formPendingField(f.formField)} = false`,
      ...(f.hasRecord ? [] : [`      ${formServerField(f.formField)} = ServerErrors.empty`]),
      ...(f.hasOpen ? [`      ${formOpenField(f.formField)} = false`] : []),
    ]),
  ];
  // Reads fire only once the app may talk to the backend: at `init`, or — under
  // an auth gate — from the session probe's result, so an unauthenticated visit
  // issues no 401/403 noise.  The eager list reads (no hosting page) and the
  // entry reads of the page the URL names go together (`startupCmds`).  A paged
  // read's first fetch already carries the state's initial page and sort, so it
  // can't disagree with what the pager renders.
  const cmds = authUi ? [] : startupCmds(reads, routed, "__model", "page");
  // `I18n.setLocale` -> `LocaleChanged`: one listener for the life of the app.
  if (locale) {
    cmds.push(
      "Cmd.ofEffect (fun dispatch -> I18n.onChange (fun tag -> dispatch (LocaleChanged tag)))",
    );
  }
  // The auth gate probes the session at init (batched with the reads).
  if (authUi) cmds.push("Cmd.OfAsync.perform Auth.checkSession () SessionChecked");
  const cmd =
    cmds.length === 0
      ? "Cmd.none"
      : cmds.length === 1
        ? cmds[0]!
        : `Cmd.batch [\n${cmds.map((c) => `    ${c}`).join("\n")}\n  ]`;
  const prefix = hasPageCmd
    ? "let init () =\n  let page = parseUrl (Router.currentPath ())\n"
    : "let init () =\n";
  if (inits.length === 0) return `let init () = { Unit = () }, ${cmd}`;
  // A create form opens with its client-prefilled cells computed: the Model is
  // bound, then seeded.
  const prefill = renderClientPrefill(forms, pageGate);
  if (prefill) {
    const body = inits.map((l) => `  ${l}`).join("\n");
    return `${prefill}\n\n${prefix}  let __model =\n    {\n${body}\n    }\n  let __model = ${CLIENT_PREFILL_FN} __model\n  __model, ${cmd}`;
  }
  // A paged read's init `Cmd` reads the model's own page/sort cells, so the
  // record has to be BOUND before the `Cmd` is built rather than returned
  // inline as the tuple's first element.
  if (reads.some((r) => r.paging?.controls) || hasPageCmd) {
    const body = inits.map((l) => `  ${l}`).join("\n");
    return `${prefix}  let __model =\n    {\n${body}\n    }\n  __model, ${cmd}`;
  }
  return `${prefix}  {\n${inits.join("\n")}\n  }, ${cmd}`;
}

/** The `Msg` union — one case per action, one `Loaded` case per read (carrying
 *  the decoded `Result<'T, string>`), and two cases per mutation (a `Delete<Agg>`
 *  trigger carrying the target id + a `<Agg>Deleted` result).  When `routed`, a
 *  `UrlChanged` case carries the new URL segments. */
export function renderMsg(
  actions: readonly ActionIR[],
  reads: readonly FelizRead[] = [],
  routed = false,
  mutations: readonly FelizMutation[] = [],
  forms: readonly FelizForm[] = [],
  operationForms: readonly FelizOperationForm[] = [],
  workflowForms: readonly FelizWorkflowForm[] = [],
  authUi = false,
  asyncEffects: readonly FelizAsyncEffect[] = [],
  pageGate = false,
  opActions: readonly FelizAction[] = [],
  boundState: readonly FelizBoundState[] = [],
  fileUploads: readonly FelizFileUpload[] = [],
  /** The `StoreUrlChanged` case a `persist: url` store's `popstate`
   *  subscription dispatches (`store-persist.ts`).  One case for the whole app
   *  — every url store reads the same query string. */
  urlStoreMsg?: string,
  /** Two or more locales ship: the `LocaleChanged` case the locale
   *  subscription dispatches. */
  locale = false,
): string {
  const cases = [
    ...(locale ? ["  | LocaleChanged of string"] : []),
    ...(urlStoreMsg ? [`  | ${urlStoreMsg}`] : []),
    // Under a page gate the probe carries the decoded claims (None on 401);
    // otherwise it's a bare authenticated? boolean.
    ...(authUi ? [`  | SessionChecked of ${pageGate ? "CurrentUser option" : "bool"}`] : []),
    ...(routed ? ["  | UrlChanged of string list"] : []),
    // One `Set<Field>` per two-way-bound controlled input (Field/Toggle/…).
    ...boundState.map(boundSetMsg),
    // Per standalone `FileUpload(bind:)`: a file-picked trigger (the browser
    // File) + an upload-completed result (the returned FileRef).
    ...fileUploads.flatMap((u) => [
      `  | ${fileSelectMsg(u.name)} of Browser.Types.File`,
      `  | ${fileUploadedMsg(u.name)} of Result<FileRef, string>`,
    ]),
    ...actions.map((a) => {
      const p = a.params[0];
      return p ? `  | ${msgCase(a.name)} of ${typeToFs(p.type)}` : `  | ${msgCase(a.name)}`;
    }),
    ...reads.flatMap((r) => [
      `  | ${r.msgCase} of Result<${readLoadedType(r)}, string>`,
      // The realtime handler has no `model` in scope, so it asks for a refetch
      // rather than issuing one — dispatching a paramless read there would
      // silently reset the user's page and sort.  Only a CONTROLLED read has
      // that state to lose, and only it dispatches this (see `realtime.ts`), so
      // declaring it for every paged read would emit a case nothing raises.
      ...(r.paging?.controls ? [`  | ${refetchMsgCase(r.field)}`] : []),
    ]),
    ...mutations.flatMap((m) => [
      `  | ${m.dispatchCase} of string`,
      `  | ${m.resultCase} of Result<unit, ServerErrors>`,
    ]),
    // A create form: one `Set` per field + a `Submit` trigger + a `Created` result.
    ...forms.flatMap((f) => [
      ...formFieldMsgs(f),
      ...(formHasFieldErrors(f) ? [`  | ${formTouchMsg(f.formType)} of string`] : []),
      ...fieldArrayMsgs(f),
      `  | ${f.submitMsg}`,
      `  | ${f.resultMsg} of Result<${f.resultType}, ServerErrors>`,
    ]),
    // An operation form: `Set` per param + a `Submit … of string` (carries the
    // route id) + a `Done` result (the op returns 204 → `unit`).
    ...operationForms.flatMap((f) => [
      ...formFieldMsgs(f),
      ...(formHasFieldErrors(f) ? [`  | ${formTouchMsg(f.formType)} of string`] : []),
      ...fieldArrayMsgs(f),
      `  | ${formToggleMsg(f.formType)}`,
      `  | ${f.submitMsg} of string`,
      `  | ${f.doneMsg} of Result<unit, ServerErrors>`,
    ]),
    // A workflow form: `Set` per param + a PARAMLESS `Submit` + a `Done` result.
    ...workflowForms.flatMap((f) => [
      ...formFieldMsgs(f),
      ...(formHasFieldErrors(f) ? [`  | ${formTouchMsg(f.formType)} of string`] : []),
      ...fieldArrayMsgs(f),
      `  | ${f.submitMsg}`,
      `  | ${f.doneMsg} of Result<${workflowResultType(f)}, ServerErrors>`,
    ]),
    // An async effect (`match await`): a trigger carrying the route id (+ any op
    // args) + a result carrying the decoded `<outcome> option` (a matched variant
    // → Some, an unmatched tag / failure → None/Error).  `<outcome>` is the single
    // variant's record type, or the discriminated-union type for a multi-variant.
    ...asyncEffects.flatMap((e) => [
      `  | ${e.triggerMsg} of ${["string", ...e.params.map((p) => p.fsType)].join(" * ")}`,
      `  | ${e.resultMsg} of Result<${e.outcomeType} option, string>`,
    ]),
    // A one-click action (`Action { instance.op }`): a trigger carrying the
    // route id + a `Done` result (the op returns 204 → `unit`).
    ...opActions.flatMap((a) => [
      `  | ${a.triggerMsg} of string`,
      `  | ${a.doneMsg} of Result<unit, ServerErrors>`,
      // M-FT.5 — an `Action { …, then: <effect> }` carries its effect as a
      // closure the `Done (Ok ())` arm runs once the POST has succeeded.
      ...(a.hasThen
        ? [
            `  | ${actionThenMsg(a)} of string * (unit -> unit)`,
            `  | ${actionThenDoneMsg(a)} of Result<unit, ServerErrors> * (unit -> unit)`,
          ]
        : []),
    ]),
  ];
  if (cases.length === 0) return "type Msg = | NoOp";
  return `type Msg =\n${cases.join("\n")}`;
}

/** One rendered fragment of an `update` arm body.  A statement contributes a
 *  model rebind / side-effect `line`, a trailing `cmd` (an Elmish command — a
 *  dispatched sibling action, …), or both.  The arm assembler concatenates the
 *  lines and batches the cmds into the arm's `(model, Cmd)` tail — so a `call`
 *  to a sibling action issues `Cmd.ofMsg` instead of the hardcoded `Cmd.none`. */
interface UpdateArmPart {
  line?: string;
  cmd?: string;
}

/** The Elmish `Msg` application form for a dispatched action: `Inc` (nullary)
 *  or `SetTerm arg` (one param).  Action Msg cases carry 0 or 1 param
 *  (`renderMsg` / the arm head), so a single rendered arg suffices. */
function dispatchMsg(action: string, args: readonly string[]): string {
  const head = msgCase(action);
  return args.length === 0 ? head : `${head} ${args.join(" ")}`;
}

/** Render one action-body statement into `update`-arm fragment(s).  Covers the
 *  same set the reference JSX walker renders in a page event handler
 *  (walker-core `emitStmt`): state writes (`:=` / `+=` / `-=`, scalar AND
 *  collection), `let` bindings, bare expression statements, and `call`s to a
 *  sibling action / a ui function.  Backend-only statement kinds (`precondition`
 *  / `requires` / `emit` / `return`) have no meaning in a frontend action — the
 *  JSX walker throws on them too — so they stay a fail-fast throw (a defensive
 *  invariant, unreachable on valid `.ddd`). */
/** The Model field an assign/add/remove target resolves to.  Inside a store
 *  action body the target is a store field (bound as a `let` local at lowering)
 *  → its namespaced `<Store><Field>`; a page/component target is `<Field>`. */
function targetModelField(name: string, ctx: FsExprCtx): string {
  if (ctx.storeScope?.fields.has(name)) return storeModelField(ctx.storeScope.store, name);
  return upperFirst(name);
}

/** Fold a (possibly nested) write target into the immutable F# record `with`
 *  update.  The ROOT segment is the Model field (PascalCase / store-namespaced,
 *  via `targetModelField`); NESTED segments are wire-record fields, which keep
 *  their exact (lowercase) source names (see `wire.ts`).  Built inside-out:
 *  `order.shipping.zip := v` →
 *  `{ model with Order = { model.Order with shipping = { model.Order.shipping with zip = v } } }`.
 *  A single-segment target collapses to `{ model with <Field> = v }` (the flat
 *  case), byte-identical to the previous root-only emission. */
function nestedFsWith(segments: readonly string[], value: string, ctx: FsExprCtx): string {
  const rootField = targetModelField(segments[0]!, ctx);
  let expr = value;
  for (let i = segments.length - 1; i >= 0; i--) {
    if (i === 0) {
      expr = `{ model with ${rootField} = ${expr} }`;
    } else {
      // Receiver at level i: `model.<Root>.<seg1>…<seg_{i-1}>`.
      const receiver = [`model.${rootField}`, ...segments.slice(1, i)].join(".");
      expr = `{ ${receiver} with ${segments[i]} = ${expr} }`;
    }
  }
  return expr;
}

/** True when the F# this expression renders to is ALREADY an `option`, so an
 *  assignment to an optional cell must NOT wrap it again.
 *
 *  Only three ExprIR shapes carry the type that answers this: the `null`
 *  literal (`FS_LEAVES.literal` spells it `None`), a member access
 *  (`memberType` — `typeToFs` spells an optional wire field `'T option`), and a
 *  ref that carries its declared `type` (a store field, a param).  Everything
 *  else — a call, a binary, a plain literal — renders a BARE value.
 *
 *  Where the answer is unknown the predicate says "not an option", which is the
 *  safe direction: an over-wrap is `string option option`, an FS0001 that
 *  `dotnet fable` refuses loudly, while an under-wrap is the defect this whole
 *  helper exists to fix — also FS0001, and previously the shipped behaviour. */
function fsYieldsOption(e: ExprIR): boolean {
  if (e.kind === "literal") return e.lit === "null";
  if (e.kind === "member") return e.memberType.kind === "optional";
  if (e.kind === "ref") return e.type?.kind === "optional";
  return false;
}

function renderUpdateStmt(stmt: ActionIR["body"][number], ctx: FsExprCtx): UpdateArmPart {
  switch (stmt.kind) {
    case "assign": {
      // An OPTIONAL cell is `'T option` on the Model (`type-fs.ts`), so a bare
      // value has to be lifted: `nickname := n` on a `string?` emitted
      // `{ model with PrefsNickname = n }` — FS0001, from a `.ddd` that
      // reported `0 error(s), 0 warning(s)`.  The same silent-codegen shape
      // wave C2 packet 2i found for an `enum` cell, and it is independent of
      // `persist:` (a `memory` store reproduces it).
      const value = renderFsExpr(stmt.value, ctx);
      const lifted =
        stmt.targetType.kind === "optional" && !fsYieldsOption(stmt.value)
          ? `(Some ${value})`
          : value;
      return {
        line: `      let model = ${nestedFsWith(stmt.target.segments, lifted, ctx)}`,
      };
    }
    case "add":
    case "remove": {
      const seg = stmt.target.segments;
      const rootField = targetModelField(seg[0]!, ctx);
      // The current value at the (possibly nested) target — the read the compound
      // is relative to.  The root is the Model field; nested segments are
      // wire-record fields (exact lowercase source names).
      const readPath = [`model.${rootField}`, ...seg.slice(1)].join(".");
      const v = renderFsExpr(stmt.value, ctx);
      // A collection target appends / removes-by-value on the F# list (`@` cons,
      // `List.filter` drop); a scalar target is an arithmetic compound
      // (`+`/`-`).  `stmt.collection` (set at lowering) is the discriminator —
      // the JS frontends read the same flag to choose `[...xs, v]` vs `x + v`.
      const value = stmt.collection
        ? stmt.kind === "add"
          ? `(${readPath} @ [ ${v} ])`
          : `(${readPath} |> List.filter (fun x -> x <> ${v}))`
        : `(${readPath} ${stmt.kind === "add" ? "+" : "-"} ${v})`;
      // Fold the new value back in through the same nested `with` chain.
      return { line: `      let model = ${nestedFsWith(seg, value, ctx)}` };
    }
    case "let":
      return { line: `      let ${fsIdent(stmt.name)} = ${renderFsExpr(stmt.expr, ctx)}` };
    case "expression":
      // Bare expression statement (`name(args)` for effect).  A bare value in a
      // pure MVU arm must be discarded — `<expr> |> ignore` keeps the arm
      // well-typed regardless of the expression's result type.
      return { line: `      ${renderFsExpr(stmt.expr, ctx)} |> ignore` };
    case "call": {
      const args = stmt.args.map((a) => renderFsExpr(a, ctx));
      if (stmt.target === "action") {
        // Dispatch the sibling action's Msg — every combined action is emitted
        // as a Model/Msg/update arm, so re-dispatch re-enters the update loop,
        // matching the JS frontends' direct handler call + re-render.
        return { cmd: `Cmd.ofMsg (${dispatchMsg(stmt.name, args)})` };
      }
      if (stmt.target === "function") {
        // A call to a ui `function` (typically `extern`) — a fully-qualified or
        // in-scope F# function.  Discard its result (effect-position call).
        return { line: `      ${stmt.name}(${args.join(", ")}) |> ignore` };
      }
      if (stmt.target === "store-action" && stmt.store) {
        // `<Store>.<action>(…)` — the store folds into the single Elmish Model,
        // so a store action is a Msg case; dispatch it (re-entering the update
        // loop, which re-renders).  Same shape as a sibling-action call.
        const head = storeMsgCase(stmt.store, stmt.name);
        return { cmd: `Cmd.ofMsg (${args.length === 0 ? head : `${head} ${args.join(" ")}`})` };
      }
      // `navigate(<Page>)` — the DOCUMENTED navigation shape (docs/actions.md).
      // It lowers as a `private-operation` call, so it used to reach the throw
      // below and KILL `ddd generate system` outright for the whole system, not
      // just this deployable.  Routed to Feliz.Router the same way the `then:`
      // path already was (`felizTarget.renderNavigate`).
      if (stmt.name === "navigate") {
        const pageRef = stmt.args[0];
        const route =
          pageRef?.kind === "ref"
            ? (ctx.pageRoutes?.get(pageRef.name) ?? `/${snake(pageRef.name)}`)
            : "/";
        return { cmd: `Cmd.navigatePath(${felizRouteSegments(route).join(", ")})` };
      }
      // `toast(<msg>)` — the documented page effect, lowered as a
      // `private-operation` call exactly like `navigate`.  It shows the same
      // built-in DOM toast an `Action { …, then: toast(…) }` runs; `from-contract.ts`
      // declares that helper ahead of `update` once an arm calls it.
      if (stmt.name === "toast") {
        const msg = args[0] ?? `""`;
        return { line: `      ${FELIZ_ACTION_TOAST} (string (${msg}))` };
      }
      // `private-operation`: a backend concept with no frontend arm.  Fail fast
      // rather than silently dropping it.
      throw new Error(
        `feliz: unsupported '${stmt.target}' call '${stmt.name}' in the MVU update arm — ` +
          `the Feliz frontend dispatches sibling/store actions and ui functions here. ` +
          `Rework the action, or extend the 'call' arm in update-emit.ts.`,
      );
    }
    case "variant-match":
      // `match await <op>()` (async effect).  A SUPPORTED effect is projected at
      // the `renderUpdate` level (its own trigger/result Msg cases + arms) and its
      // action is filtered out of the plain-action path, so its body never reaches
      // here; an UNSUPPORTED shape is gated at validation
      // (`loom.feliz-async-effect-unsupported`).  Either way this arm is a
      // defensive backstop, unreachable on validated `.ddd`.  See M-T6.15.
      throw new Error(
        "feliz: a `match await` (async effect) statement reached the per-statement update " +
          "renderer — a supported effect is projected at the update level, an unsupported one " +
          "is gated at validation (loom.feliz-async-effect-unsupported).",
      );
    default:
      // `precondition` / `requires` / `emit` / `return` are backend-only
      // statement kinds — the reference JSX walker (`emitStmt`) throws on them
      // too ("no meaning in a page event handler").  Unreachable on valid
      // frontend `.ddd`; a defensive fail-fast, not a silent drop.
      throw new Error(
        `feliz: unsupported action statement '${stmt.kind}' in the MVU update arm — ` +
          `it has no meaning in a frontend action (backend-only). ` +
          `This is unreachable on valid .ddd; see update-emit.ts.`,
      );
  }
}

/** The `update` function — one arm per action, plus two arms per read (the
 *  decoded `Ok` stores `Loaded`, the `Error` stores `LoadError`).  When
 *  `routed`, a `UrlChanged` arm re-parses the URL into `CurrentPage`. */
export function renderUpdate(
  actions: readonly ActionIR[],
  state: readonly StateFieldIR[],
  reads: readonly FelizRead[] = [],
  routed = false,
  mutations: readonly FelizMutation[] = [],
  forms: readonly FelizForm[] = [],
  operationForms: readonly FelizOperationForm[] = [],
  workflowForms: readonly FelizWorkflowForm[] = [],
  authUi = false,
  stores: readonly StoreIR[] = [],
  asyncEffects: readonly FelizAsyncEffect[] = [],
  pageGate = false,
  opActions: readonly FelizAction[] = [],
  boundState: readonly FelizBoundState[] = [],
  fileUploads: readonly FelizFileUpload[] = [],
  /** The `| StoreUrlChanged -> …` arm re-seeding every `persist: url` store
   *  field from the query string (`store-persist.ts`); undefined when the app
   *  has no url store, so its `update` is byte-identical. */
  storeUrlArm?: string,
  /** Page name -> declared `route:` — what a `navigate(<Page>)` statement in an
   *  action body resolves against.  Empty on a non-routed ui. */
  pageRoutes: ReadonlyMap<string, string> = new Map(),
  /** The ui ships the `I18n` module (model text renders through it). */
  i18n = false,
  /** Two or more locales ship: the `LocaleChanged` arm records the new locale. */
  locale = false,
): string {
  const stateNames = new Set(state.map((s) => s.name));
  // An update arm runs outside every page view fn, so a body that reads the
  // route `id` resolves it off the already-parsed `CurrentPage`.  Spread into
  // every arm ctx below (a non-routed ui has no `Page` type at all).
  const armRouteId = {
    ...(routed ? { routeId: ROUTE_ID_FROM_MODEL } : {}),
    ...(i18n ? { i18n: true } : {}),
  };
  // One `| Set<Field> v -> …` arm per two-way-bound controlled input.
  // A control of a server-paged read turns its setter into a refetch; every
  // other bound input keeps the plain `Cmd.none` assignment.
  const refetches = refetchByControlField(reads);
  const boundArms = boundState.map((b) => boundSetArm(b, refetches.get(upperFirst(b.name))));
  // Per standalone `FileUpload(bind:)`: the file-picked trigger fires the upload
  // `Cmd` (multipart POST /files), and the result sets the `File` Model field to
  // `Some ref` on success (an error is dropped — the field stays as it was).
  const fileUploadArms = fileUploads.map((u) => {
    const field = upperFirst(u.name);
    return (
      `  | ${fileSelectMsg(u.name)} file -> model, Cmd.OfAsync.perform Api.uploadFile file ${fileUploadedMsg(u.name)}\n` +
      `  | ${fileUploadedMsg(u.name)} (Ok fileRef) -> { model with ${field} = Some fileRef }, Cmd.none\n` +
      `  | ${fileUploadedMsg(u.name)} (Error _) -> model, Cmd.none`
    );
  });
  const byIdReads = reads.filter((r) => r.single);
  const hasPageCmd = hasPageEntryReads(reads, routed);
  // The auth gate: the session probe resolves to Authed / Anon.  Under a page
  // gate it also stashes the decoded claims (`Some user`) so a gated view can
  // test them; `None` (401 / decode failure) falls to Anon.  Authed is also the
  // moment the app's reads may first fire (`init` issues none under a gate): the
  // eager lists plus the entry reads of the page the URL names.
  const startup = startupCmds(reads, routed, "__nextModel", "__nextModel.CurrentPage");
  // A create form's client-prefilled cells are computed again whenever the
  // form may have opened: the session arrived, or the URL changed.
  const prefills = renderClientPrefill(forms, pageGate) !== undefined;
  const opened = (m: string): string => (prefills ? `${CLIENT_PREFILL_FN} ${m}` : m);
  const authed = (fields: string): string =>
    startup.length === 0
      ? prefills
        ? `${opened(`{ model with ${fields} }`)}, Cmd.none`
        : `{ model with ${fields} }, Cmd.none`
      : `(let __nextModel = ${opened(`{ model with ${fields} }`)} in __nextModel, ${batchCmds(startup)})`;
  const authArms = authUi
    ? pageGate
      ? [
          `  | SessionChecked (Some user) -> ${authed("Session = Authed; CurrentUser = Some user")}\n` +
            "  | SessionChecked None -> { model with Session = Anon }, Cmd.none",
        ]
      : [
          `  | SessionChecked true -> ${authed("Session = Authed")}\n` +
            "  | SessionChecked false -> { model with Session = Anon }, Cmd.none",
        ]
    : [];
  // On navigation, re-parse the URL.  With page-entry reads, entering a page
  // must refetch: reset every byId field to `Loading` and fire `pageCmd` (which
  // issues the fetches for the newly-active page, or `Cmd.none`).  Under an auth
  // gate nothing fires until the session is `Authed` — `SessionChecked` fires the
  // current page's reads when it resolves.  The router also reports the URL the
  // app STARTED on; that page's reads are already in flight from startup, so a
  // URL naming the current page fetches nothing.
  const routeArms = routed
    ? hasPageCmd
      ? [
          "  | UrlChanged segments ->\n" +
            "      let page = parseUrl segments\n" +
            "      if page = model.CurrentPage then model, Cmd.none\n" +
            "      else\n" +
            `        let __nextModel = ${opened(
              `{ model with CurrentPage = page${byIdReads
                .map((r) => `; ${r.field} = Loading`)
                .join("")} }`,
            )}\n` +
            `        __nextModel, ${authUi ? "(if __nextModel.Session = Authed then pageCmd __nextModel page else Cmd.none)" : "pageCmd __nextModel page"}`,
        ]
      : [
          `  | UrlChanged segments -> ${opened("{ model with CurrentPage = parseUrl segments }")}, Cmd.none`,
        ]
    : [];
  // Assemble one `| Msg [param] -> …body… model, <cmd>` arm from a rendered
  // body.  Shared by page/component actions and store actions (which fold into
  // the same single-program Model/Msg/update — the store arm just renders under
  // a `storeScope` so its own fields resolve to their namespaced Model field).
  const assembleArm = (head: string, body: readonly ActionIR["body"][number][], ctx: FsExprCtx) => {
    // A `let` binds a local for the statements AFTER it, shadowing a same-named
    // state cell / store field (`let total = n + 10  n := total` reads the
    // local, not `model.Total`) — the scope lowering resolved the ref in.
    let scoped = ctx;
    const parts = body.map((s) => {
      const part = renderUpdateStmt(s, scoped);
      if (s.kind === "let") scoped = { ...scoped, locals: new Set([...scoped.locals, s.name]) };
      return part;
    });
    const lines = parts.map((pt) => pt.line).filter((l): l is string => l !== undefined);
    const cmds = parts.map((pt) => pt.cmd).filter((c): c is string => c !== undefined);
    const cmd =
      cmds.length === 0
        ? "Cmd.none"
        : cmds.length === 1
          ? cmds[0]
          : `Cmd.batch [ ${cmds.join("; ")} ]`;
    const bodyLines = lines.length > 0 ? `${lines.join("\n")}\n` : "";
    return `${head}\n${bodyLines}      model, ${cmd}`;
  };
  const actionArms = actions.map((a) => {
    const p = a.params[0];
    const ctx: FsExprCtx = {
      stateNames,
      locals: new Set(p ? [p.name] : []),
      pageRoutes,
      ...armRouteId,
    };
    const head = p ? `  | ${msgCase(a.name)} ${fsIdent(p.name)} ->` : `  | ${msgCase(a.name)} ->`;
    return assembleArm(head, a.body, ctx);
  });
  // Store action arms — one Msg case per `<Store>.<action>`, rendered with a
  // `storeScope` so the store's own fields (bound as `let` locals at lowering)
  // resolve to their namespaced Model field (`count` → `model.CartCount`).
  const storeArms = stores.flatMap((store) => {
    const fields = new Set(store.state.map((f) => f.name));
    return store.actions.map((a) => {
      const p = a.params[0];
      const ctx: FsExprCtx = {
        stateNames,
        locals: new Set(p ? [p.name] : []),
        storeScope: { store: store.name, fields },
        pageRoutes,
        ...armRouteId,
      };
      const msg = storeMsgCase(store.name, a.name);
      const head = p ? `  | ${msg} ${fsIdent(p.name)} ->` : `  | ${msg} ->`;
      return assembleArm(head, a.body, ctx);
    });
  });
  const readArms = reads.map((r) => {
    if (r.paging) {
      return (
        `  | ${r.msgCase} (Ok (data, meta)) -> { model with ${r.field} = Loaded data; ${r.paging.metaField} = meta }, Cmd.none\n` +
        `  | ${r.msgCase} (Error e) -> { model with ${r.field} = LoadError e }, Cmd.none` +
        (r.paging.controls
          ? `\n  | ${refetchMsgCase(r.field)} -> model, ${pagedReadCmd(r, "model")}`
          : "")
      );
    }
    // A byId read of an aggregate seeds each of its op forms that prefill from
    // the record, so an update form opens on the current values.
    const seeded =
      r.single && r.field === byIdFieldName(r.aggregate)
        ? operationForms.filter((f) => f.aggregate === r.aggregate && f.seed && opHasForm(f))
        : [];
    const seedSets = seeded
      .map(
        (f) =>
          `; ${f.formField} = (match data with | Some __record -> ${f.seed} | None -> ${f.emptyBinding})`,
      )
      .join("");
    return (
      `  | ${r.msgCase} (Ok data) -> { model with ${r.field} = Loaded data${seedSets} }, Cmd.none\n` +
      `  | ${r.msgCase} (Error e) -> { model with ${r.field} = LoadError e }, Cmd.none`
    );
  });
  // A button's request runs through `Cmd.OfAsync.either` for the same reason a
  // form's does: a network failure is an exception inside the async.
  const buttonCmd = (task: string, arg: string, resultMsg: string): string =>
    `Cmd.OfAsync.either ${task} ${arg} ${resultMsg} (fun _ -> ${resultMsg} (Error ServerErrors.unreachable))`;
  // A refused delete or action button has no form to hold the message: it shows
  // in a toast, and the page stays as it was.
  const refusedToast = `model, Cmd.ofEffect (fun _ -> ${FELIZ_REFUSAL_TOAST} (ServerErrors.refusalText e))`;
  // A delete: the trigger fires the `Cmd`; on success navigate to the list
  // route (the record is gone), on a refusal stay put and toast the message.
  const mutationArms = mutations.map((m) => {
    const nav = `Cmd.navigatePath(${m.navigateSegs.map((s) => `"${s}"`).join(", ")})`;
    return (
      `  | ${m.dispatchCase} id -> model, ${buttonCmd(`Api.${m.apiFn}`, "id", m.resultCase)}\n` +
      `  | ${m.resultCase} (Ok ()) -> model, ${nav}\n` +
      `  | ${m.resultCase} (Error e) -> ${refusedToast}`
    );
  });
  // A `Touch<Form> field` arm — records a blurred field name in the touched set
  // so its inline error becomes visible (shared by create / operation / workflow
  // forms; empty for a form with no message-bearing fields).
  const touchArm = (f: FormRecord): string[] =>
    formHasFieldErrors(f)
      ? [
          `  | ${formTouchMsg(f.formType)} field -> { model with ${formTouchedField(
            f.formField,
          )} = Set.add field model.${formTouchedField(f.formField)} }, Cmd.none`,
        ]
      : [];
  // A submit clears the form's previous rejection; a failed one files the
  // decoded `ServerErrors` on the Model for the view to render.
  const clearServer = (f: FormRecord): string =>
    `${formServerField(f.formField)} = ServerErrors.empty`;
  // A submit runs through `Cmd.OfAsync.either`, not `perform`: a network failure
  // (the request never produced a response) is an exception inside the async,
  // and `perform` would drop it — the form would sit pending, with nothing said.
  // It lands as the form-level message instead.
  const submitCmd = (task: string, arg: string, resultMsg: string): string =>
    `Cmd.OfAsync.either ${task} ${arg} ${resultMsg} (fun _ -> ${resultMsg} (Error ServerErrors.unreachable))`;
  // The in-flight bracket: set at submit, cleared by the result.
  const pendingOn = (f: FormRecord): string => `${formPendingField(f.formField)} = true`;
  const pendingOff = (f: FormRecord): string => `${formPendingField(f.formField)} = false`;
  const ignoreWhilePending = (f: FormRecord, msgPattern: string): string =>
    `  | ${msgPattern} when model.${formPendingField(f.formField)} -> model, Cmd.none`;
  // A create form: per-field setters (functional record update), a submit that
  // fires the POST `Cmd`, and a `Created` result that resets the form + navigates.
  const formArms = forms.map((f) => {
    const setters = formFieldSetterArms(f);
    // On success land on the NEW record's DETAIL page (`/<coll>/<id>`), not the
    // collection — the standard create→detail CRUD flow every other Loom frontend
    // follows.  The create Api fn resolves the new record's id (from the `{ id }`
    // response envelope), so append it to the collection segments.
    const nav = `Cmd.navigatePath(${[...f.navigateSegs.map((s) => `"${s}"`), "__id"].join(", ")})`;
    return [
      ...setters,
      ...touchArm(f),
      ...fieldArrayUpdateArms(f),
      ignoreWhilePending(f, f.submitMsg),
      `  | ${f.submitMsg} -> { model with ${clearServer(f)}; ${pendingOn(f)} }, ${submitCmd(`Api.${f.apiFn}`, `model.${f.formField}`, f.resultMsg)}`,
      `  | ${f.resultMsg} (Ok __id) -> { model with ${f.formField} = ${f.emptyBinding}; ${pendingOff(f)} }, ${nav}`,
      `  | ${f.resultMsg} (Error e) -> { model with ${formServerField(f.formField)} = e; ${pendingOff(f)} }, Cmd.none`,
    ].join("\n");
  });
  // An operation form: per-field setters, a submit that fires the id-qualified
  // POST `Cmd` (the api fn is curried `(id) (form)`), and a `Done` result that
  // resets the form + navigates.
  // #27 — a `versioned` update passes the loaded record's version to the api
  // fn (its `If-Match`), read off the Model's byId read of the aggregate.
  const ifMatchArg = (f: FelizOperationForm): string =>
    f.ifMatch
      ? ` ${ifMatchVersionExpr(
          f.aggregate,
          reads.some((r) => r.field === byIdFieldName(f.aggregate) && r.single),
        )}`
      : "";
  const operationArms = operationForms.map((f) => {
    const setters = formFieldSetterArms(f);
    // The op acts on the record the user is looking at, so success stays on its
    // page and reloads what the page shows (the record's fields, its `can_<op>`
    // probe, the lists it hosts) instead of navigating away from it.
    const reload = hasPageCmd ? "pageCmd model model.CurrentPage" : "Cmd.none";
    const pending = ignoreWhilePending(f, `${f.submitMsg} _`);
    const server = formServerField(f.formField);
    const toggle = `  | ${formToggleMsg(f.formType)} -> { model with ${formOpenField(f.formField)} = not model.${formOpenField(f.formField)} }, Cmd.none`;
    const close = `${formOpenField(f.formField)} = false`;
    // A PARAM-LESS op (`confirm()`) has no form record: the submit posts `()`
    // (empty body) and the done arm doesn't reset a form field.
    if (!opHasForm(f)) {
      return [
        toggle,
        pending,
        `  | ${f.submitMsg} id -> { model with ${server} = ServerErrors.empty; ${pendingOn(f)} }, ${submitCmd(`(Api.${f.apiFn} id${ifMatchArg(f)})`, "()", f.doneMsg)}`,
        `  | ${f.doneMsg} (Ok ()) -> { model with ${pendingOff(f)}; ${close} }, ${reload}`,
        `  | ${f.doneMsg} (Error e) -> { model with ${server} = e; ${pendingOff(f)} }, Cmd.none`,
      ].join("\n");
    }
    return [
      ...setters,
      ...touchArm(f),
      ...fieldArrayUpdateArms(f),
      toggle,
      pending,
      `  | ${f.submitMsg} id -> { model with ${clearServer(f)}; ${pendingOn(f)} }, ${submitCmd(`(Api.${f.apiFn} id${ifMatchArg(f)})`, `model.${f.formField}`, f.doneMsg)}`,
      `  | ${f.doneMsg} (Ok ()) -> { model with ${f.formField} = ${f.emptyBinding}; ${pendingOff(f)}; ${close} }, ${reload}`,
      `  | ${f.doneMsg} (Error e) -> { model with ${server} = e; ${pendingOff(f)} }, Cmd.none`,
    ].join("\n");
  });
  // A workflow form: per-field setters, a PARAMLESS submit firing the POST
  // `Cmd`, and a `Done` result that resets + navigates.
  const workflowArms = workflowForms.map((f) => {
    const setters = formFieldSetterArms(f);
    // A run that created a record opens it; any other lands on the home page.
    const ok = f.resultSegment ? "(Ok id)" : "(Ok ())";
    const nav = f.resultSegment
      ? `Cmd.navigatePath(${[...f.resultSegment.split("/").map((s) => `"${s}"`), "id"].join(", ")})`
      : `Cmd.navigatePath(${f.navigateSegs.map((s) => `"${s}"`).join(", ")})`;
    const pending = ignoreWhilePending(f, f.submitMsg);
    const server = formServerField(f.formField);
    // A PARAM-LESS workflow (`run()`) has no form record: the submit posts `()`
    // (empty body) and the done arm doesn't reset a form field.
    if (!wfHasForm(f)) {
      return [
        pending,
        `  | ${f.submitMsg} -> { model with ${server} = ServerErrors.empty; ${pendingOn(f)} }, ${submitCmd(`Api.${f.apiFn}`, "()", f.doneMsg)}`,
        `  | ${f.doneMsg} ${ok} -> { model with ${pendingOff(f)} }, ${nav}`,
        `  | ${f.doneMsg} (Error e) -> { model with ${server} = e; ${pendingOff(f)} }, Cmd.none`,
      ].join("\n");
    }
    return [
      ...setters,
      ...touchArm(f),
      ...fieldArrayUpdateArms(f),
      pending,
      `  | ${f.submitMsg} -> { model with ${clearServer(f)}; ${pendingOn(f)} }, ${submitCmd(`Api.${f.apiFn}`, `model.${f.formField}`, f.doneMsg)}`,
      `  | ${f.doneMsg} ${ok} -> { model with ${f.formField} = ${f.emptyBinding}; ${pendingOff(f)} }, ${nav}`,
      `  | ${f.doneMsg} (Error e) -> { model with ${server} = e; ${pendingOff(f)} }, Cmd.none`,
    ].join("\n");
  });
  // An async effect (`match await`) projects to four arms: the trigger fires the
  // `Cmd.OfAsync.perform` (the api fn is curried `(id) ()`), then the result
  // reduces the decoded `<Succ> option` — the success arm under `(Ok (Some p))`
  // (its body rendered with `p` bound), the `else` body under BOTH `(Ok None)`
  // (the tag didn't match / no success) and `(Error _)` (a thrown / non-2xx).
  const asyncEffectArms = asyncEffects.flatMap((e) => {
    const elseCtx: FsExprCtx = { stateNames, locals: new Set(), ...armRouteId };
    // Trigger arm: destructure `(id, <param>, …)` (named after the op params) and
    // fire the curried api fn.
    const argNames = e.params.map((p) => fsIdent(p.name));
    const triggerPat = e.params.length === 0 ? "id" : `(id, ${argNames.join(", ")})`;
    const apiArgs = ["id", ...argNames].join(" ");
    const arms: string[] = [
      `  | ${e.triggerMsg} ${triggerPat} -> model, Cmd.OfAsync.perform (Api.${e.apiFn} ${apiArgs}) () ${e.resultMsg}`,
    ];
    // One result arm per named variant.  Single-variant → `(Ok (Some b))`;
    // multi-variant → `(Ok (Some (<DuCase> b)))`.  A variant that binds a local
    // its body never reads gets a `_` binder so `--warnings-as-errors` stays green.
    for (const v of e.variants) {
      const ctx: FsExprCtx = {
        stateNames,
        locals: new Set(v.binding ? [v.binding] : []),
        ...armRouteId,
      };
      const inner = (b: string) => (e.isMulti ? `(${v.duCase} ${b})` : b);
      // The binder is a model name — an F# keyword (`member`, `begin`) takes the
      // double-backtick spelling its body refs already get (`ctx.locals`).
      const arm = assembleArm(
        `  | ${e.resultMsg} (Ok (Some ${inner(v.binding ? fsIdent(v.binding) : "_")})) ->`,
        v.body,
        ctx,
      );
      if (v.binding) {
        const bodyPortion = arm.slice(arm.indexOf("\n") + 1);
        const used = new RegExp(`\\b${v.binding}\\b`).test(bodyPortion);
        arms.push(used ? arm : `  | ${e.resultMsg} (Ok (Some ${inner("_")})) ->\n${bodyPortion}`);
      } else {
        arms.push(arm);
      }
    }
    // The unmatched / failure outcome reduces the `else` body — or a no-op when
    // the source had no `else` (an empty body → `model, Cmd.none`).
    const elseBody = e.elseBody ?? [];
    arms.push(assembleArm(`  | ${e.resultMsg} (Ok None) ->`, elseBody, elseCtx));
    arms.push(assembleArm(`  | ${e.resultMsg} (Error _) ->`, elseBody, elseCtx));
    return arms;
  });
  // A one-click action: the trigger fires the id-qualified POST `Cmd`; on
  // success it refetches the detail read (`pageCmd` when byId reads exist) and
  // the page's list reads of the same aggregate (a row-scoped action mutates a
  // row of one), so the UI reflects the mutation — the MVU twin of React's
  // query invalidation.  On error it stays put.
  const opActionArms = opActions.map((a) => {
    const refetches = [
      ...(hasPageCmd ? ["pageCmd model model.CurrentPage"] : []),
      // The lists of the aggregate no page hosts (a hosted list is refetched by
      // `pageCmd` when its page is current, and on its next entry otherwise).
      ...eagerReads(reads, routed)
        .filter((r) => r.aggregate === a.aggregate)
        .map((r) => listReadCmd(r, "model")),
    ];
    const refetch =
      refetches.length === 0
        ? "Cmd.none"
        : refetches.length === 1
          ? refetches[0]!
          : `Cmd.batch [ ${refetches.join("; ")} ]`;
    const plain =
      `  | ${a.triggerMsg} id -> model, ${buttonCmd(`Api.${a.apiFn}`, "id", a.doneMsg)}\n` +
      `  | ${a.doneMsg} (Ok ()) -> model, ${refetch}\n` +
      `  | ${a.doneMsg} (Error e) -> ${refusedToast}`;
    if (!a.hasThen) return plain;
    // M-FT.5 — the `then:` effect runs only on SUCCESS, after the refetch is
    // queued (the JSX `mutateAsync({}).then(() => …)` ordering).
    const then = actionThenMsg(a);
    const thenDone = actionThenDoneMsg(a);
    return (
      `${plain}\n` +
      `  | ${then} (id, andThen) -> model, Cmd.OfAsync.either Api.${a.apiFn} id (fun r -> ${thenDone} (r, andThen)) (fun _ -> ${thenDone} (Error ServerErrors.unreachable, andThen))\n` +
      `  | ${thenDone} (Ok (), andThen) -> model, Cmd.batch [ ${refetch}; Cmd.ofEffect (fun _ -> andThen ()) ]\n` +
      `  | ${thenDone} (Error e, _) -> ${refusedToast}`
    );
  });
  const arms = [
    ...(locale ? ["  | LocaleChanged tag -> { model with Locale = tag }, Cmd.none"] : []),
    ...authArms,
    ...(storeUrlArm ? [storeUrlArm] : []),
    ...routeArms,
    ...boundArms,
    ...fileUploadArms,
    ...actionArms,
    ...storeArms,
    ...asyncEffectArms,
    ...readArms,
    ...mutationArms,
    ...formArms,
    ...operationArms,
    ...workflowArms,
    ...opActionArms,
  ];
  if (arms.length === 0) {
    return "let update (msg: Msg) (model: Model) =\n  match msg with\n  | NoOp -> model, Cmd.none";
  }
  return `let update (msg: Msg) (model: Model) =\n  match msg with\n${arms.join("\n")}`;
}
