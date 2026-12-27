// Builder-call resolution (BuilderCall.type is a bare string, not a
// cross-reference).

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { nearestName } from "../../util/edit-distance.js";
import { contextMembers } from "../builtin-libraries.js";
import { isInferredContainment } from "../containment.js";
import type { DddServices } from "../ddd-module.js";
import {
  chainProperties,
  declaredCreateParams,
  factoryArgs,
  factoryCallOf,
  factoryInputFieldNames,
  factoryInputNames,
  factoryRecordFields,
  ignoredStampFields,
  isRecordFormCreate,
} from "../factory-call.js";
import type {
  Aggregate,
  BuilderCall,
  EntityPart,
  Expression,
  Model,
  NameRef,
  PayloadDecl,
  Property,
  Ui,
  ValueObject,
} from "../generated/ast.js";
import {
  isAggregate,
  isBoundedContext,
  isBuilderCall,
  isCallSuffix,
  isComponent,
  isContainment,
  isEntityPart,
  isLambda,
  isNameRef,
  isObjectLit,
  isPayloadDecl,
  isPostfixChain,
  isProperty,
  isStateField,
  isStringLit,
  isUi,
  isValueObject,
} from "../generated/ast.js";
import { unpagedDirectRead, unpagedTable } from "../paged-table.js";
import {
  containmentType,
  envForNode,
  isAssignable,
  resolveTypeRef,
  type Ty,
  typeOf,
  typeToString,
} from "../type-system.js";
import { isWalkerPrimitive } from "../walker-stdlib.js";
import { canPromoteLiteralTo } from "./_shared.js";
import { misfit } from "./branch-values.js";
import { modelContents } from "./model-contents.js";

/** Bindable page-body inputs — they wire to a `state` field via `bind:`. */
const BINDABLE_INPUTS: ReadonlySet<string> = new Set([
  "Field",
  "NumberField",
  "PasswordField",
  "MultilineField",
  "Toggle",
  "SelectField",
  "FileUpload",
]);

/** A bindable input (`Field`, `Toggle`, …) binds to page `state` through
 *  `bind:`.  Writing `value:` instead — the React habit — is silently dropped
 *  by the walker: the input renders uncontrolled and no `useState` is emitted.
 *  Warn and suggest `bind:` so the silent no-op can't recur. */
export function checkBindableInputArgs(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (node.$type !== "BuilderCall") continue;
    const bc = node as BuilderCall;
    if (!BINDABLE_INPUTS.has(bc.type)) continue;
    for (const entry of bc.entries) {
      if (entry.name === "value") {
        accept("warning", diagMessage("loom.bindable-input-value-arg", { type: bc.type }), {
          node: entry,
          property: "name",
          code: "loom.bindable-input-value-arg",
        });
      }
    }
  }
}

/** `loom.table-paged-read` — a `Table` over a read that answers one page, with
 *  no pager: the rows after the first page cannot be reached.  The fix hint
 *  writes the paged form. */
export function checkUnpagedTables(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isBuilderCall(node)) continue;
    const direct = unpagedDirectRead(node);
    if (direct)
      accept(
        "error",
        diagMessage("loom.table-paged-read#direct", { read: direct.$cstNode?.text ?? "" }),
        { node: direct, code: "loom.table-paged-read" },
      );
    const site = unpagedTable(node);
    if (!site) continue;
    const read = site.read.$cstNode?.text ?? "";
    if (node.entries.some((e) => e.name === "filter"))
      accept("error", diagMessage("loom.table-paged-read#filter", { read }), {
        node: site.rows,
        code: "loom.table-paged-read",
      });
    else
      accept("error", diagMessage("loom.table-paged-read", { read, rows: site.data.param }), {
        node: site.rows,
        code: "loom.table-paged-read",
      });
  }
}

/** `loom.table-key-invalid` — a `Table`'s `key:` is a lambda over the row whose
 *  value is text, a whole number, an enum value or an id. */
export function checkTableKeys(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isBuilderCall(node) || node.type !== "Table") continue;
    for (const entry of node.entries) {
      if (entry.name !== "key") continue;
      const got = keyMisfit(entry.value);
      if (got)
        accept("error", diagMessage("loom.table-key-invalid", { got }), {
          node: entry,
          code: "loom.table-key-invalid",
        });
    }
  }
}

const KEY_PRIMITIVES: ReadonlySet<string> = new Set(["string", "guid", "int", "long"]);

/** What `value` is instead of a row key, or undefined when it is one.  A body
 *  that did not type is another check's to report. */
function keyMisfit(value: Expression): string | undefined {
  if (!isLambda(value)) return "no lambda";
  if (!value.body) return "a block";
  const body = value.body as Expression;
  const t = typeOf(body, envForNode(body));
  if (t.kind === "unknown" || t.kind === "id" || t.kind === "enum") return undefined;
  if (t.kind === "primitive" && KEY_PRIMITIVES.has(t.name)) return undefined;
  return `a '${typeToString(t)}'`;
}

/** Extract the bare state-field name a `bind:` expression references —
 *  a `NameRef` (`bind: docState`) or a suffix-less `PostfixChain` whose
 *  head is a `NameRef`.  Anything else (a member access, a call) isn't a
 *  bare state-field bind, so returns undefined. */
function bareBindName(value: Expression | undefined): string | undefined {
  if (!value) return undefined;
  if (isNameRef(value)) return value.name;
  if (isPostfixChain(value) && value.suffixes.length === 0 && isNameRef(value.head)) {
    return value.head.name;
  }
  return undefined;
}

/** `loom.file-upload-not-file-field` — a `FileUpload { …, bind: x }` (and
 *  the auto-rendered form input of a `File`-typed field) must bind a
 *  `File`-typed page `state` field.  Binding a non-`File` field would emit
 *  a `field.onChange(fileRef)` write against a mistyped state slot; the
 *  gap only surfaces later as a `tsc` mismatch, so reject it here.
 *
 *  Minimal, clear-case only: it resolves the `bind:` name against the
 *  enclosing page/component/store `state {}` fields.  When the name can't
 *  be resolved to a declared state field (an out-of-scope or dynamic ref),
 *  it stays silent — that's a different diagnostic's concern. */
/** `Dropdown { trigger: …, label: …, <items>, empty?: … }` — the shape the
 *  menu button renders.  `trigger:` is what opens it and `label:` is the menu's
 *  accessible name, so both are required; a menu needs at least one item; and
 *  `empty:` shows only when the items are one `For` over an empty collection,
 *  so it is refused beside any other items (it could never show). */
export function checkDropdownShape(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (node.$type !== "BuilderCall") continue;
    const bc = node as BuilderCall;
    if (bc.type !== "Dropdown") continue;
    if (!bc.entries.some((e) => e.name === "trigger")) {
      accept("error", diagMessage("loom.dropdown-arg-missing#trigger"), {
        node: bc,
        property: "type",
        code: "loom.dropdown-arg-missing",
      });
    }
    if (!bc.entries.some((e) => e.name === "label")) {
      accept("error", diagMessage("loom.dropdown-arg-missing#label"), {
        node: bc,
        property: "type",
        code: "loom.dropdown-arg-missing",
      });
    }
    const items = bc.entries.filter((e) => e.name === undefined);
    if (items.length === 0) {
      accept("error", diagMessage("loom.dropdown-no-items"), {
        node: bc,
        property: "type",
        code: "loom.dropdown-no-items",
      });
    }
    const empty = bc.entries.find((e) => e.name === "empty");
    const onlyFor =
      items.length === 1 &&
      items[0]!.value.$type === "BuilderCall" &&
      (items[0]!.value as BuilderCall).type === "For";
    if (empty && items.length > 0 && !onlyFor) {
      accept("error", diagMessage("loom.dropdown-empty-needs-for"), {
        node: empty,
        property: "name",
        code: "loom.dropdown-empty-needs-for",
      });
    }
  }
}

export function checkFileUploadBinding(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (node.$type !== "BuilderCall") continue;
    const bc = node as BuilderCall;
    if (bc.type !== "FileUpload") continue;
    const bindEntry = bc.entries.find((e) => e.name === "bind");
    if (!bindEntry) continue; // no bind: — the pack renders an unbound stub
    const name = bareBindName(bindEntry.value);
    if (name === undefined) continue;
    // Resolve the state field within the nearest state-bearing container.
    const container = AstUtils.getContainerOfType(
      bc,
      (n): n is AstNode => n.$type === "Page" || n.$type === "Component" || n.$type === "Store",
    );
    if (!container) continue;
    let field: import("../generated/ast.js").StateField | undefined;
    for (const inner of AstUtils.streamAllContents(container)) {
      if (isStateField(inner) && inner.name === name) {
        field = inner;
        break;
      }
    }
    if (!field) continue; // unresolved ref — not this check's concern
    // `File?` is the honest type of a file not chosen yet: the upload writes
    // the same reference into either.
    const t = resolveTypeRef(field.type);
    const bound = t.kind === "optional" ? t.inner : t;
    if (bound.kind === "primitive" && bound.name === "File") continue;
    accept("error", diagMessage("loom.file-upload-not-file-field", { name, t: describeType(t) }), {
      node: bindEntry,
      property: "value",
      code: "loom.file-upload-not-file-field",
    });
  }
}

/** Short human name for a resolved type, for the diagnostic message. */
function describeType(t: Ty): string {
  if (t.kind === "primitive") return `'${t.name}'`;
  if (t.kind === "id") return `an id reference`;
  if (t.kind === "enum") return `an enum`;
  return `not a File`;
}

/** A record type is not callable: a value object, an entity part or a
 *  record payload is built with `Name { slot: value, ... }`, so `Name(args)`
 *  names nothing callable.  Unreported, every backend emits the class called
 *  as a function.  The AST shape is a `PostfixChain` whose first suffix is a
 *  `CallSuffix` and whose head is a bare `NameRef` resolving to one of those
 *  declarations in the enclosing context or at file scope. */
export function checkRecordTypeCalls(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isPostfixChain(node)) continue;
    const first = node.suffixes[0];
    if (!first || !isCallSuffix(first)) continue;
    const head = node.head;
    if (head.$type !== "NameRef") continue;
    const name = (head as NameRef).name;
    const ctx = AstUtils.getContainerOfType(node, isBoundedContext);
    const inContext = (ctx?.members ?? []).some(
      (m) =>
        (isValueObject(m) && m.name === name) ||
        (isAggregate(m) && m.members.some((inner) => isEntityPart(inner) && inner.name === name)),
    );
    const atFileScope = model.members.some(
      (m) =>
        (isValueObject(m) && m.name === name) ||
        (isPayloadDecl(m) && m.name === name && m.variants.length === 0),
    );
    if (!inContext && !atFileScope) continue;
    accept("error", diagMessage("loom.member-not-callable#name", { name }), {
      node,
      code: "loom.member-not-callable",
    });
  }
}

// ---------------------------------------------------------------------------
// `loom.unknown-construction-field` (M-T6.18) — a record built with
// `X { field: value, … }` must only name fields the record DECLARES.  A typo'd
// or stale field name (`Money { amount: …, bogus: 3 }`) is not caught by
// `checkBuilderCallType`, which resolves the type NAME but never the entries,
// so it mis-generates (`new Money(…, 3)` — a stray positional arg / dropped
// field) and surfaces only downstream in `tsc`/`gradle`/`mix`.  This is the
// narrowest slice of the parameter-passing gap: an entry name that isn't a
// declared field is unambiguously wrong (no optional / required / derived
// nuance, no type inference, no `Env`).  Completeness + entry-VALUE type checks
// are the follow-on slices.  Scoped to RECORD construction (value object /
// entity part / record payload); walker primitives + components have their own
// arg surfaces and are skipped.
// ---------------------------------------------------------------------------

/** True when `node` sits inside a FRONTEND declaration — a `ui` block (which
 *  encloses its areas, pages, components and stores) or a model-level
 *  `component` (the one frontend declaration that may also live at the root of
 *  a document, so the `ui` container check alone misses it).
 *
 *  This is the POSITION half of walker-primitive resolution.  `Money`, `Card`,
 *  `Table`, `Stack`, `Badge`, `Field`, … are walker primitives only where the
 *  walker runs: in a page/component body.  In an aggregate `operation`, a
 *  `derived` / `invariant`, a value-object body, a workflow or a domain
 *  service, a `Money { … }` is an ordinary record construction, and treating it
 *  as a primitive there silently disables every construction check on it
 *  (`loom.unknown-construction-field`, `loom.construction-missing-field`,
 *  `loom.create-field-type`) — 18 of the 56 primitive names are plausible
 *  domain records, so the hole is wide.  Erring toward "primitive" INSIDE the
 *  frontend subtree keeps page bodies exactly as they were: `Money { p.price }`
 *  on a page is still the formatter, and still reports nothing. */
function inFrontendDecl(node: AstNode): boolean {
  return (
    AstUtils.getContainerOfType(node, isUi) !== undefined ||
    AstUtils.getContainerOfType(node, isComponent) !== undefined
  );
}

/** Resolve a `BuilderCall` to the RECORD declaration it constructs — a value
 *  object, an entity part, or a record payload (`error`/`payload`/… with fields,
 *  not a `= A | B` union) — mirroring `checkBuilderCallType`'s record branches.
 *  Returns undefined for components and unknown names (those aren't records;
 *  `checkBuilderCallType` owns their diagnostics), and for walker primitives
 *  spelled INSIDE a page/component body, where the name is the primitive rather
 *  than a record (see `inFrontendDecl`). */
export function resolveRecordDecl(
  bc: BuilderCall,
  model: Model,
): ValueObject | EntityPart | PayloadDecl | undefined {
  const name = bc.type;
  if (isWalkerPrimitive(name) && inFrontendDecl(bc)) return undefined;
  const isRecordPayload = (m: unknown): m is PayloadDecl =>
    isPayloadDecl(m) && m.name === name && m.variants.length === 0;
  const ctx = AstUtils.getContainerOfType(bc, isBoundedContext);
  for (const m of ctx ? contextMembers(ctx) : []) {
    if (isValueObject(m) && m.name === name) return m;
    if (isRecordPayload(m)) return m;
    if (isAggregate(m)) {
      for (const inner of m.members) {
        if (isEntityPart(inner) && inner.name === name) return inner;
      }
    }
  }
  for (const m of model.members) {
    if (isValueObject(m) && m.name === name) return m;
    if (isRecordPayload(m)) return m;
  }
  return undefined;
}

/** The constructible field names of a record decl.  For a value object / entity
 *  part these are the declared `Property` members plus any `contains` members
 *  (an entity part's nested collections/singletons are set at construction —
 *  `Shipment { carrier: …, labels: [Label { … }] }`).  Derived / invariant /
 *  function members are computed, not constructor inputs.  (`.filter(isProperty)`
 *  over the union-of-member-arrays doesn't narrow, so gather explicitly.) */
function recordFieldNames(decl: ValueObject | EntityPart | PayloadDecl): Set<string> {
  if (isPayloadDecl(decl)) return new Set(decl.fields.map((f) => f.name));
  const names = new Set<string>();
  for (const m of decl.members) {
    if (isProperty(m) || isContainment(m)) names.add(m.name);
  }
  return names;
}

/** The constructible fields of a record decl mapped to their declared TYPE —
 *  the type-checking twin of `recordFieldNames`, consumed by the entry-VALUE
 *  check (`checkConstructionArgTypes` in `statements.ts`, which has the lexical
 *  `Env` to type each entry value).  A `Property` / payload field resolves via
 *  `resolveTypeRef`; a `contains` member is its part type (an array when the
 *  containment is a collection). */
export function recordFieldTypes(decl: ValueObject | EntityPart | PayloadDecl): Map<string, Ty> {
  const out = new Map<string, Ty>();
  if (isPayloadDecl(decl)) {
    for (const f of decl.fields) out.set(f.name, resolveTypeRef(f.type));
    return out;
  }
  for (const m of decl.members) {
    if (isProperty(m)) {
      out.set(m.name, resolveTypeRef(m.type));
    } else if (isContainment(m)) {
      out.set(m.name, containmentType(m));
    }
  }
  return out;
}

/** The REQUIRED constructor fields of a record decl — a declared `Property`
 *  that is non-optional (`T`, not `T?`), has no `= default`, and isn't
 *  `provenanced` (those are auto-filled at construction).  `contains` members
 *  auto-default to empty and are never required, so only `Property` members are
 *  considered.  Consumed by the completeness check. */
function requiredFieldNames(decl: ValueObject | EntityPart | PayloadDecl): Set<string> {
  const req = new Set<string>();
  const consider = (p: Property) => {
    // A `contains`-less entity-typed field is a containment — it auto-defaults
    // to empty at construction, exactly like an explicit `contains` member, so
    // it is never a required constructor input.
    if (p.type?.optional || p.default || p.provenanced || isInferredContainment(p)) return;
    req.add(p.name);
  };
  if (isPayloadDecl(decl)) {
    for (const f of decl.fields) consider(f);
    return req;
  }
  for (const m of decl.members) if (isProperty(m)) consider(m);
  return req;
}

/** Reject a construction entry whose name isn't a declared field of the record
 *  (`loom.unknown-construction-field`), and a construction that OMITS a required
 *  field (`loom.construction-missing-field`, M-T6.18 — completes the record
 *  construction gap: name + value type + presence).  Both are pure name-set
 *  checks over the model stream, so no lexical env is needed. */
export function checkConstructionFields(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (node.$type !== "BuilderCall") continue;
    const bc = node as BuilderCall;
    const decl = resolveRecordDecl(bc, model);
    if (!decl) continue; // not a record — primitive / component / unknown-type
    const fields = recordFieldNames(decl);
    const provided = new Set<string>();
    let hasPositional = false;
    for (const entry of bc.entries) {
      // Positional entries (`Card { "hi" }`) carry no name — not a field ref.
      if (typeof entry.name !== "string") {
        hasPositional = true;
        continue;
      }
      provided.add(entry.name);
      if (!fields.has(entry.name)) {
        accept(
          "error",
          diagMessage("loom.unknown-construction-field", {
            type: bc.type,
            name: entry.name,
            size: fields.size > 0,
            fields: [...fields].join(", "),
            suggestion: nearestName(entry.name, fields),
          }),
          { node: entry, property: "name", code: "loom.unknown-construction-field" },
        );
      }
    }
    // Completeness: every required field must be supplied.  Skip when the
    // construction mixes in a positional entry — the provided-set can't be read
    // by name, so requiring fields would risk a false positive.
    if (!hasPositional) {
      const missing = [...requiredFieldNames(decl)].filter((n) => !provided.has(n));
      if (missing.length > 0) {
        accept(
          "error",
          diagMessage("loom.construction-missing-field", {
            type: bc.type,
            length: missing.length === 1 ? "" : "s",
            missing: missing.join(", "),
          }),
          { node: bc, property: "type", code: "loom.construction-missing-field" },
        );
      }
    }
  }
}

/** Resolve a bare name to the `Aggregate` it names, scoped from `from` —
 *  the enclosing context first (the common, single-context case), then any
 *  context in the model (a cross-context `Other id` link constructed inline).
 *  `from` is any node inside the scope (a factory-call `NameRef`, or a bare
 *  `BuilderCall` whose type mis-uses the `{ }` literal on an aggregate). */
function resolveAggregateByName(name: string, from: AstNode, model: Model): Aggregate | undefined {
  const ctx = AstUtils.getContainerOfType(from, isBoundedContext);
  for (const m of ctx?.members ?? []) {
    if (isAggregate(m) && m.name === name) return m;
  }
  for (const top of model.members) {
    if (isBoundedContext(top)) {
      for (const m of top.members) {
        if (isAggregate(m) && m.name === name) return m;
      }
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// `loom.create-unknown-field` / `loom.create-server-field` — validate the
// argument NAMES of an aggregate factory call `Agg.create(x: a, …)`.  The
// generated factory input is the aggregate's create-input contract — declared
// `Property` members whose access is NOT `managed`/`token`/`internal` (the same
// `forCreateInput` matrix the wire DTO and every backend's `create(...)` derive
// from).  Passing a server-owned field (`Task.create(createdAt: now())` where
// `createdAt` is `managed`, or a capability-injected `tenantId`/`version`) or a
// typo'd name would emit a call the emitted project's OWN `tsc`/`vitest`
// refuses (the field isn't on the factory input type).  This closes that gap at
// the call site — the factory twin of `loom.unknown-construction-field` for
// record builders.
//
// Only named arguments are read here: positions bind to inputs by
// construction.  A writable field a declared `create(…)` leaves out is
// `loom.create-args`.
// ---------------------------------------------------------------------------

const SERVER_OWNED_ACCESS: ReadonlySet<string> = new Set(["managed", "token", "internal"]);

export function checkFactoryCreateFields(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    const fc = factoryCallOf(node);
    if (!fc || isRecordFormCreate(fc.call.args)) continue;
    const agg = fc.agg;
    // The names a call may pass: the factory input, plus the writable fields a
    // declared `create(…)` leaves out (`loom.create-args` names those).
    const createInput = new Set<string>(factoryInputNames(agg, fc.call.member));
    const ignored = ignoredStampFields(fc);
    const writable = new Set<string>(factoryInputFieldNames(agg));
    const serverOwned = new Map<string, string>();
    for (const m of chainProperties(agg)) {
      const access = typeof m.access === "string" ? m.access : "";
      if (SERVER_OWNED_ACCESS.has(access)) serverOwned.set(m.name, access);
    }

    for (const arg of fc.call.args) {
      if (!arg.name) continue;
      const name = String(arg.name);
      if (createInput.has(name) || writable.has(name) || ignored.has(name)) continue;
      if (serverOwned.has(name)) {
        accept(
          "error",
          diagMessage("loom.create-server-field", {
            name: agg.name,
            name2: name,
            serverOwned: serverOwned.get(name),
          }),
          { node: arg, property: "name", code: "loom.create-server-field" },
        );
      } else {
        accept(
          "error",
          diagMessage("loom.create-unknown-field", {
            name: agg.name,
            name2: name,
            size: createInput.size > 0,
            createInput: [...createInput].join(", "),
            suggestion: nearestName(name, createInput),
          }),
          { node: arg, property: "name", code: "loom.create-unknown-field" },
        );
      }
    }
  }
}

// ---------------------------------------------------------------------------
// `loom.create-field-type` — the VALUE-type twin of `checkFactoryCreateFields`
// (M-T6.18 gap #3).  That gate checks the object-literal KEYS of a crud
// factory call `Agg.create(…)` against the create-input contract; this
// checks each entry's VALUE against the target field's declared type.  A
// wrong-typed create input (`Order.create(qty: "abc")` where `qty: int`)
// names a valid field, so `checkFactoryCreateFields` passes it, then the emitted
// backend's create-input DTO (`int qty`) fails its OWN tsc/gradle/mix.
//
// `Agg.create(…)` is the WIRE boundary, not a domain assignment — it is
// deliberately more permissive than `:=` / `emit` (which reject `string` into a
// `datetime`/`X id` field).  Create-input values are JSON-shaped: a `string`
// literal is the idiomatic form for `datetime`/`guid` (ISO / UUID text) and for
// an `X id` reference (`holder: "00000000-…"`), exactly as the shipping examples
// write them.  So the check compares WIRE FAMILIES (number / bool / text /
// object), flagging only an unambiguous cross-family mismatch (`qty: "abc"` —
// text into a numeric field) and never a same-family wire coercion.  This keeps
// the false-positive rate at zero on the real corpus while still catching the
// "wrong JSON kind" that breaks the emitted DTO.  Model-wide, so it fires
// wherever the factory call lives — aggregate ops, workflow bodies, page actions.
// ---------------------------------------------------------------------------

type WireFamily = "num" | "bool" | "text" | "obj" | "skip";

/** The wire (JSON) family a create-input value serialises as.  `skip` means
 *  "don't compare" — an unknown / json / File / array / optional-unknown type
 *  whose shape is too loose to flag without risking a false positive. */
function wireFamily(t: Ty): WireFamily {
  const base = t.kind === "optional" ? t.inner : t;
  switch (base.kind) {
    case "primitive":
      if (
        base.name === "int" ||
        base.name === "long" ||
        base.name === "decimal" ||
        base.name === "money"
      )
        return "num";
      if (base.name === "bool") return "bool";
      if (
        base.name === "string" ||
        base.name === "date" ||
        base.name === "datetime" ||
        base.name === "guid"
      )
        return "text";
      return "skip"; // json / File — arbitrary wire shape
    case "id":
    case "enum":
      return "text"; // ids + enum values serialise as strings on the wire
    case "valueobject":
      return "obj";
    case "record":
      return base.shape.of === "aggregate" ||
        base.shape.of === "part" ||
        base.shape.of === "event" ||
        base.shape.of === "payload"
        ? "obj"
        : "skip";
    default:
      return "skip"; // unknown / array / slot / action …
  }
}

/** `X id` into `guid`, through `?` and `[]` on both sides. */
function isIdIntoGuid(value: Ty, target: Ty): boolean {
  const v = value.kind === "optional" ? value.inner : value;
  const t = target.kind === "optional" ? target.inner : target;
  if (v.kind === "array" && t.kind === "array") return isIdIntoGuid(v.element, t.element);
  return v.kind === "id" && t.kind === "primitive" && t.name === "guid";
}

/** A literal written in its JSON form, which the emitters coerce: an id, a date
 *  or an enum value as text, a value object as an object literal. */
function isJsonLiteral(e: Expression, expected: Ty): boolean {
  const t = expected.kind === "optional" ? expected.inner : expected;
  if (isObjectLit(e)) return t.kind === "valueobject" || t.kind === "record";
  if (!isStringLit(e)) return false;
  return (
    t.kind === "id" ||
    (t.kind === "enum" && (!t.ref || t.ref.values.some((v) => v.name === e.value))) ||
    (t.kind === "primitive" && ["guid", "date", "datetime", "decimal", "money"].includes(t.name))
  );
}

/** A create input takes what is assignable to it; also anything into a `json`,
 *  an id into a `string`, its text on every backend, and a `string` into a
 *  `guid`. */
function fitsCreateInput(value: Ty, expected: Ty): boolean {
  if (isAssignable(value, expected)) return true;
  const t = expected.kind === "optional" ? expected.inner : expected;
  if (t.kind !== "primitive") return false;
  const v = value.kind === "optional" ? value.inner : value;
  const isString = v.kind === "primitive" && v.name === "string";
  return (
    t.name === "json" || (t.name === "string" && v.kind === "id") || (t.name === "guid" && isString)
  );
}

export function checkFactoryCreateFieldTypes(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    const fc = factoryCallOf(node);
    if (!fc || isRecordFormCreate(fc.call.args)) continue;
    const agg = fc.agg;
    // A stamped field an `ignoring` hands to the caller is no factory input, so
    // the call maps as a record; it is typed like any other field below.
    const ignored = ignoredStampFields(fc);
    const mapped = factoryArgs(agg, fc.call.args, fc.call.member);
    const record =
      ignored.size > 0
        ? factoryRecordFields(agg, fc.call.args, fc.call.member)
        : mapped.kind === "fields"
          ? mapped.fields
          : undefined;
    if (!record) continue; // `loom.create-args` reports it

    // Create-input contract mapped to declared types: the declared
    // `create(…)` parameters when there are any, else the `Property` members
    // (inherited ones included) whose access is NOT server-owned
    // (`managed`/`token`/`internal`), the same set `checkFactoryCreateFields` admits by name.
    const createInput = new Map<string, Ty>();
    const params = declaredCreateParams(agg, fc.call.member);
    if (params) {
      for (const p of params) createInput.set(p.name, resolveTypeRef(p.type));
    } else {
      for (const m of chainProperties(agg)) {
        const access = typeof m.access === "string" ? m.access : "";
        if (!SERVER_OWNED_ACCESS.has(access)) createInput.set(m.name, resolveTypeRef(m.type));
      }
    }

    for (const m of chainProperties(agg)) {
      if (ignored.has(m.name)) createInput.set(m.name, resolveTypeRef(m.type));
    }

    const env = envForNode(fc.chain);
    const fields = record.map((f) => ({
      name: f.name,
      value: f.value,
      node: fc.call.args.find((a) => a.value === f.value)!,
    }));
    for (const entry of fields) {
      const name = entry.name;
      const expected = createInput.get(name);
      if (!expected) continue; // unknown / server-owned key — `checkFactoryCreateFields`' concern
      // Nullability, checked before the wire-family comparison (which strips the
      // optional): a `T?` value — a `currentUser.<T? claim>`, an optional param
      // or let, the `null` literal — into a non-optional create-input field is the
      // same error `:=` / construction / call args report.  A `requires x != null`
      // does not narrow it, and the backends' typed create inputs reject it
      // (.NET CS1503 `CustomerId?` → `CustomerId`).
      if (expected.kind !== "optional" && expected.kind !== "unknown" && expected.kind !== "any") {
        const value = typeOf(entry.value, env);
        if (value.kind === "optional" || value.kind === "never") {
          const isNull = value.kind === "never" || value.inner.kind === "never";
          // Quote the author's own spelling in the suggested fixes when it is a
          // simple path (the shape narrowing matches); anything else reads as `x`.
          const text = entry.value.$cstNode?.text ?? "";
          const src = /^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/.test(text) ? text : "x";
          accept(
            "error",
            isNull
              ? diagMessage("loom.create-field-type#null", {
                  name: agg.name,
                  name2: name,
                  expected: typeToString(expected),
                })
              : diagMessage("loom.create-field-type#nullable", {
                  name: agg.name,
                  name2: name,
                  expected: typeToString(expected),
                  actual: typeToString(value),
                  src,
                }),
            { node: entry.node, property: "value", code: "loom.create-field-type" },
          );
          continue;
        }
      }
      // A typed `X id` (or `X id[]`) EXPRESSION into a `guid` (`guid[]`) field.
      // The permissiveness below is for JSON-shaped input, but an id is a typed
      // value on every backend that names it (.NET `ProvId`, java `ProvId`,
      // python's `NewType`), so no create factory takes it as a bare guid — the
      // same widening every call argument already refuses.
      if (isIdIntoGuid(typeOf(entry.value, env), expected)) {
        accept(
          "error",
          diagMessage("loom.create-field-id-target#guid", {
            name: agg.name,
            name2: name,
            expected: typeToString(expected),
            actual: typeToString(typeOf(entry.value, env)),
          }),
          { node: entry.node, property: "value", code: "loom.create-field-id-target" },
        );
        continue;
      }
      // A page's action sends the value as JSON; everywhere else the factory is
      // called with typed values, so the wire comparison below is only the first
      // of two.
      const strict = (): void => {
        if (AstUtils.getContainerOfType(node, isUi)) return;
        const bad = misfit(
          entry.value,
          env,
          (t, e) =>
            fitsCreateInput(t, expected) ||
            canPromoteLiteralTo(e, expected) ||
            isJsonLiteral(e, expected),
        );
        if (!bad) return;
        accept(
          "error",
          diagMessage("loom.create-field-type#type", {
            name: agg.name,
            name2: name,
            expected: typeToString(expected),
            actual: typeToString(bad.type),
            branch: bad.branch,
          }),
          { node: entry.node, property: "value", code: "loom.create-field-type" },
        );
      };
      const expFam = wireFamily(expected);
      // Only compare when the field is a concrete scalar wire family; skip
      // `obj`/`skip` targets (a VO / nested / json field — an inline object
      // literal into a VO is not a cross-family error and would false-positive).
      if (expFam !== "num" && expFam !== "bool" && expFam !== "text") {
        strict();
        continue;
      }
      const actual = typeOf(entry.value, env);
      if (actual.kind === "unknown") continue; // typo'd bare value — reported at its source
      // TWO ids that name DIFFERENT aggregates are never a wire coercion.
      // The permissiveness above is for JSON-shaped input — a `string` literal
      // standing in for a `datetime` / `guid` / `X id`, which is how the
      // shipped examples write a create call.  A typed `B id` EXPRESSION is
      // not that: it is a resolved reference to the wrong aggregate, and both
      // sit in the `text` wire family, so the family comparison waved it
      // through.  `create` is the one place where the wrong id becomes a
      // persisted row, and a production workflow could write one with
      // `0 error(s)` — while the SAME confusion in an assignment or a
      // comparison is caught precisely ("Cannot assign 'B id' to 'A id'").
      if (expected.kind === "id" && actual.kind === "id" && expected.name !== actual.name) {
        accept(
          "error",
          diagMessage("loom.create-field-id-target", {
            name: agg.name,
            name2: name,
            expected: typeToString(expected),
            actual: typeToString(actual),
          }),
          { node: entry.node, property: "value", code: "loom.create-field-id-target" },
        );
        continue;
      }
      const actFam = wireFamily(actual);
      // Same family (incl. every wire coercion — string→datetime, string→id) or a
      // loose/object actual → accept.  A numeric-literal promotion (`qty: 5` into
      // a `money`/`decimal` field) is same-family too, so it needs no special case.
      if (actFam === "skip" || actFam === "obj" || actFam === expFam) {
        strict();
        continue;
      }
      accept(
        "error",
        diagMessage("loom.create-field-type", {
          name: agg.name,
          name2: name,
          expFam: expFam === "num" ? "numeric" : expFam === "bool" ? "boolean" : "text",
          expected: typeToString(expected),
          actual: typeToString(actual),
        }),
        { node: entry.node, property: "value", code: "loom.create-field-type" },
      );
    }
  }
}

/** v2 BuilderCall type names are bare strings (no cross-reference) —
 *  resolve them at validation time and reject unknown names with a
 *  diagnostic listing the four admissible categories.
 *
 *  When `services` is provided the lookup falls through to the
 *  workspace-wide index for top-level components declared in
 *  another `.ddd` document; without it (single-document path,
 *  e.g. unit tests) only the document under validation is consulted. */
export function checkBuilderCallType(
  model: Model,
  accept: ValidationAcceptor,
  services?: DddServices,
): void {
  for (const node of modelContents(model)) {
    if (node.$type !== "BuilderCall") continue;
    const bc = node as BuilderCall;
    const name = bc.type;
    // 1. Walker primitive (stdlib).
    if (isWalkerPrimitive(name)) continue;
    // 2. VO / EntityPart in enclosing context.
    const ctx = AstUtils.getContainerOfType(bc, isBoundedContext);
    if (ctx) {
      let resolved = false;
      for (const m of ctx.members) {
        if (isValueObject(m) && m.name === name) {
          resolved = true;
          break;
        }
        // A record payload (`payload`/`command`/`query`/`response`/`error` with
        // fields, not a named `= A | B` union) is a structural record, so it's
        // constructible by the same builder-call form — `NotFound { resource:
        // … }`.  This is the producer-side surface for exception-less returns
        // (exception-less.md); lowering routes the name to an `object` ExprIR.
        if (isPayloadDecl(m) && m.name === name && m.variants.length === 0) {
          resolved = true;
          break;
        }
        if (isAggregate(m)) {
          for (const inner of m.members) {
            if (inner.$type === "EntityPart" && (inner as EntityPart).name === name) {
              resolved = true;
              break;
            }
          }
          if (resolved) break;
        }
      }
      if (resolved) continue;
    }
    // 2b. Root-level value object declared at the top of the SAME document
    //     (the ambient shared kernel — `valueobject` outside any context).
    //     The enclosing context's VOs are checked above; this adds the
    //     file-level ones so `Money { … }` resolves when `Money` is
    //     declared at model scope.  Cross-document root VOs are not
    //     constructible by bare name (the builder-call type is a plain
    //     string, not a linked reference), so only the local document is
    //     consulted — matching the lowering resolver
    //     (`findValueObjectByName` in src/ir/lower/lower-types.ts).
    if (model.members.some((m) => isValueObject(m) && (m as { name: string }).name === name)) {
      continue;
    }
    // 2c. Root-level record payload (`error`/`payload`/… at file scope, the
    //     ambient shared kernel — exception-less.md A1).  Constructible by the
    //     builder-call form like a context-local record payload (case 2),
    //     matching the lowering resolver (`findPayloadByName`'s root fallback).
    if (model.members.some((m) => isPayloadDecl(m) && m.name === name && m.variants.length === 0)) {
      continue;
    }
    // 3. User-defined component in enclosing UI (ui-scope wins on
    //    name collision with a top-level component declared in the
    //    same workspace).
    const ui = AstUtils.getContainerOfType(bc, (n): n is Ui => n.$type === "Ui");
    if (ui) {
      const userComp = ui.members.some(
        (m) => m.$type === "Component" && (m as { name: string }).name === name,
      );
      if (userComp) continue;
    }
    // 4. Top-level component (declared as a `ModelMember` rather than
    //    inside a `ui { … }`).  Workspace-wide via the import-graph
    //    walk; matches by bare name.  Local document checked first
    //    (avoids paying for index lookup when the call lives in the
    //    same file as the declaration); if missing, the workspace
    //    index is consulted so a multi-file project sees a component
    //    declared in any imported sibling.
    const localTopLevel = (model as Model).members.some(
      (m) => isComponent(m) && (m as { name: string }).name === name,
    );
    if (localTopLevel) continue;
    if (services) {
      const index = services.shared.workspace.IndexManager;
      // Don't filter by node type at the index level: a typo-tolerant
      // lookup keeps the surface honest even if the description's
      // `type` doesn't match exactly.  Component descriptions exported
      // by `DddScopeComputation.collectExportedSymbols` carry the bare name,
      // so a name match is sufficient (the corresponding node is
      // checked below to be a Component).
      let workspaceTopLevel = false;
      for (const desc of index.allElements()) {
        if (desc.name !== name) continue;
        if (desc.type === "Component") {
          workspaceTopLevel = true;
          break;
        }
      }
      if (workspaceTopLevel) continue;
    }
    // 5. The name IS a declared aggregate — the author reached for the value-
    //    object `{ }` literal on an aggregate root.  An aggregate has identity
    //    and invariants the factory enforces, so it is constructed through its
    //    `create({ … })` factory, never the bare builder literal.  Special-case
    //    the diagnostic (instead of the generic "unknown builder type" below,
    //    which talks about walker primitives and misroutes the fix) so it names
    //    the actual remedy.
    if (resolveAggregateByName(name, bc, model)) {
      accept("error", diagMessage("loom.aggregate-not-a-builder", { name }), {
        node: bc,
        property: "type",
        code: "loom.aggregate-not-a-builder",
      });
      continue;
    }
    accept("error", diagMessage("loom.unknown-builder-type", { name }), {
      node: bc,
      property: "type",
      code: "loom.unknown-builder-type",
    });
  }
}
