// Macro definition surface — the public API that stdlib and
// project-local macro modules write against.
//
// A macro is a TypeScript function from typed args to a list of
// AST fragments that get spliced into the host declaration's body.
// The expander (`src/macros/expander.ts`) invokes `expand()` once
// per `with X(...)` call site, validates the args against `params`,
// and splices the result into the host.
//
// All AST nodes returned from `expand()` MUST be constructed via
// the factories in `./factories.ts` so they carry origin metadata
// pointing back at the `with` invocation — that's how validator
// diagnostics on synthesised members resolve to the user's source
// instead of an unhelpful "no source location" stub.

import type {
  Aggregate,
  AggregateMember,
  Api,
  ApiStatus,
  BoundedContext,
  ContextMember,
  Route,
  TypeRef,
  Ui,
  UiMember,
} from "../../language/generated/ast.js";
import type { OriginToken } from "../../language/macro-origin.js";
import type { BoundDecl } from "../../language/tenancy-scope.js";

// Re-exported so existing `import type { OriginToken } from "./define.js"`
// sites (expander.ts, factories.ts, factories-internals.ts, index.ts,
// unfold-macro.ts) keep resolving unchanged — the token's contract now
// lives at the language/AST layer (`src/language/macro-origin.ts`) since
// both the expander and IR lowering need it without an `ir/` → `macros/`
// edge.
export type { OriginToken };

/** Macros attach to one of a fixed set of host kinds.  Each kind
 * determines (a) the AST type of `target` in `ExpandContext`,
 * (b) the member type the macro is required to return, (c) which
 * `with` clause positions can invoke it (validator-enforced). */
export type MacroTarget = "aggregate" | "ui" | "context" | "api";

/** Maps a target kind to the AST type of the host node. */
export interface TargetNodeOf {
  aggregate: Aggregate;
  ui: Ui;
  context: BoundedContext;
  api: Api;
}

/** Maps a target kind to the member type the macro must return.  An
 * `api`-targeted macro emits `Route`s (the api-hosted transport
 * bindings) — the expander splices them into the api's `routes[]`. */
export interface MemberTypeOf {
  aggregate: AggregateMember;
  ui: UiMember;
  context: ContextMember;
  api: Route | ApiStatus;
}

/** Declares a typed parameter on a macro.  The validator parses
 * `with X(name: value)` arguments per this spec, defaults missing
 * optional params, and reports type mismatches with diagnostics
 * pointing at the offending arg. */
export type ParamType =
  | { kind: "string"; default?: string }
  | { kind: "bool"; default?: boolean }
  | { kind: "int"; default?: number }
  | { kind: "ref"; of: RefKinds; optional?: true }
  | { kind: "refList"; of: RefKinds; default?: [] }
  /** Fields of the declaration another argument names: `[title, note]`, or the macro
   *  that writes the list (`searchFields(of: Task, except: [note])`).  The names are the
   *  macro's to look up. */
  | { kind: "fields"; macro: string; optional: true };

/** A list of fields left to a macro. */
export interface FieldsCall {
  readonly macro: string;
  /** The declaration named; absent for each one the outer call is for. */
  readonly of?: string;
  readonly except: readonly string[];
}

/** The declaration kind(s) a ref argument resolves against — one kind, or a
 *  list for a POLYMORPHIC argument (`pagedHandler(of: <Criterion |
 *  Retrieval>)`): the first kind holding the name wins, and the macro reads
 *  the resolved node's `$type` to tell them apart. */
export type RefKinds = NamedDeclKind | readonly NamedDeclKind[];

/** Named-decl kinds that a macro arg can cross-reference.  Limited
 * to the set actually useful at expansion time — extend when a new
 * macro needs it.
 *
 * `"Policy"` resolves the FUNCTION form only (`policy Name(): bool = …`),
 * never the anonymous / read-ladder `policy { … }` block — a macro takes a
 * policy so it can splice `requires <Name>()` into a body it owns, and a read
 * ladder is not callable.  See `crud(requires: …)`. */
export type NamedDeclKind =
  | "Aggregate"
  | "Subdomain"
  | "BoundedContext"
  | "Workflow"
  | "Projection"
  /** An aggregate Loom declares in the context (`AuditEntry`), which `"Aggregate"` alone
   *  leaves out. */
  | "BuiltinAggregate"
  | "ValueObject"
  | "EnumDecl"
  | "Criterion"
  | "Retrieval"
  | "Policy"
  | "Permission"
  | "Role"
  | "Api";

/** A declared parameter list: name -> spec. */
export type ParamSpec = Record<string, ParamType>;

/** TypeScript translation of a ParamSpec value-at-runtime.  Each
 * field's type is inferred from its declared `kind`. */
export type ParamValues<P extends ParamSpec> = {
  [K in keyof P]: ParamValue<P[K]>;
};

type ParamValue<T extends ParamType> = T extends { kind: "string" }
  ? string
  : T extends { kind: "bool" }
    ? boolean
    : T extends { kind: "int" }
      ? number
      : T extends { kind: "ref"; optional: true }
        ? unknown | undefined
        : T extends { kind: "ref" }
          ? unknown
          : T extends { kind: "refList" }
            ? readonly unknown[]
            : T extends { kind: "fields" }
              ? FieldsCall | readonly string[] | undefined
              : never;

/** Context passed to a macro's `expand` function.  `target` is the
 * host AST node (an `Aggregate` for trait macros, `Ui` for
 * scaffold-style macros).  `args` is the parsed, type-checked,
 * default-filled argument bag.  `origin` is an opaque token that
 * the factories use to tag synthesised nodes for diagnostics.
 * `invokeMacro` lets a context-level macro programmatically run an
 * aggregate-level macro against a child aggregate — the outside-in
 * composition pattern the context `softDelete` uses to fan
 * `softDeletable` across every aggregate in a context.  Returned
 * AST nodes are tagged with the passed target so the expander
 * splices them into that target's `members[]` rather than the
 * caller's host.  Inside-out invocation (aggregate macro calling
 * a context macro) is forbidden by the expander's splice-time
 * descendant check. */
export interface ExpandContext<P extends ParamSpec, T extends MacroTarget> {
  target: TargetNodeOf[T];
  args: ParamValues<P>;
  origin: OriginToken;
  invokeMacro: (
    name: string,
    opts: { target: object; args?: Record<string, unknown> },
  ) => unknown[];
  /** Report a non-fatal `loom.*` warning against the `with` call, for a macro
   * that deliberately skips part of its scope.  Absent when the host drives
   * `expand` outside the expander (e.g. the unfold code action). */
  warn?: (code: `loom.${string}`, message: string) => void;
  /** Report a `loom.*` error against the `with` call — for a macro that cannot
   * expand in this model (e.g. a precondition the model does not meet).  The
   * call's `loom.*` code still needs a catalog entry.  Absent outside the
   * expander. */
  error?: (code: `loom.${string}`, message: string) => void;
  /** Mark `node` as a SIBLING of the host: the expander splices it next to the
   * host (into the host aggregate's context) instead of into the host's own
   * members, and expands any `with` clause it carries.  Only an aggregate host
   * inside a context emits siblings; elsewhere the node is refused with
   * `loom.macro-escapes-host`.  A sibling is named per host (prefixed with the
   * host's name), so two expansions never emit the same declaration.  Returns
   * `node`, so a macro can write `ctx.sibling(aggregate(…))` inline. */
  sibling?: <N extends object>(node: N) => N;
  /** Workspace facts a macro may read to decide what to emit.  The expander
   * reads them off the model's declarations (macro expansion runs before
   * linking, so these are the WRITTEN names). */
  facts?: MacroFacts;
}

/** Workspace facts available to `expand` through `ExpandContext.facts`. */
export interface MacroFacts {
  /** The registry of the tenancy the macro's host belongs to
   *  (`tenancy using <Registry>`).  A macro names it as `spelledAt` does:
   *  another context may declare an aggregate of that name. */
  tenancyRegistry?: BoundDecl;
  /** Its declaration. */
  registryDecl?: Aggregate;
  /** The `user { id: <T> }` field's type. */
  userIdType?: TypeRef;
  /** The names of the `user { … }` block's fields. */
  userFields?: ReadonlySet<string>;
  /** The names of the `roles { }` catalogue, in declaration order. */
  roles?: readonly string[];
  /** The aggregate the tenancy block's `partnership using` entry binds: its
   *  rows link tenants. */
  partnership?: BoundDecl;
  /** The membership aggregate (the membership macro's host): one person's membership of
   *  one tenant, with its `<H>Status` status enum. */
  membership?: BoundDecl;
  /** Whether live targets alone host and read the context of this name
   *  (`servedByLiveTargets`), so its scaffolded reads take the live shape. */
  servedLive?: (context: string) => boolean;
  /** The membership aggregate of every tenancy the project declares, for a
   *  macro whose host is no context's (`routes` on an api). */
  memberships?: readonly BoundDecl[];
  /** The registry of every tenancy the project declares, for such a macro. */
  registries?: readonly BoundDecl[];
  /** The project's api declarations, in declaration order. */
  apis?: readonly Api[];
  /** Whether several contexts declare an aggregate, a workflow or a projection of this
   *  name, so that outside them it is written with its context. */
  sharedName?: (name: string) => boolean;
}

/** A macro registered with the compiler.  Stdlib ships these
 * pre-built; project-local `.loom/macros/*.ts` modules export
 * them via `export default defineMacro({ ... })`. */
export interface MacroDefinition<
  P extends ParamSpec = ParamSpec,
  T extends MacroTarget = MacroTarget,
> {
  /** Identifier the user writes in `with <name>(...)`. */
  name: string;
  /** Host kind this macro attaches to. */
  target: T;
  /** Typed parameter declaration.  May be omitted for zero-arg
   * macros like `timestamped`. */
  params?: P;
  /** Optional human description, surfaced in hover/completion. */
  description?: string;
  /** Optional version of the macro API this macro was authored
   * against.  Currently informational; will gate API compatibility
   * once the surface stabilises. */
  apiVersion?: 1;
  /** Expand only after every aggregate/ui/context/api `with` clause in the
   * document has run.  For macros that READ the finished aggregate surface of
   * their scope (members spliced by other macros such as `crud`) rather
   * than contribute to it — document order would otherwise show them a
   * context's aggregates before those are expanded. */
  late?: boolean;
  /** The host keeps a capability tag (the annotation lowering's
   * `collectCapabilities` reads), as a prelude capability would record it:
   * the macro's own name.  Without it the tag that downstream gates key on is
   * lost.  A macro whose capability has another name applies it instead
   * (`applyCapability`), as `has sharing` writes `is shareable`. */
  marker?: boolean;
  /** Why `unfold` leaves a call of this macro alone: what it says beside the members it
   * writes, which those do not say. */
  noUnfold?: string;
  /** The arguments of the smaller calls of this macro that write the same together:
   * `unfold` replaces the call by them.  Absent, or undefined for these arguments:
   * `unfold` writes the members out. */
  levels?(ctx: {
    target: TargetNodeOf[T];
    args: ParamValues<P>;
  }): readonly Record<string, unknown>[] | undefined;
  /** The expansion function.  Returns the list of members to
   * splice into the host, plus any siblings marked with `ctx.sibling`.
   * Members MUST be constructed via the factories so they carry origin
   * metadata. */
  expand(ctx: ExpandContext<P, T>): (MemberTypeOf[T] | ContextMember)[];
}

/** Identity function with type inference — the canonical entry
 * point for macro authors. */
export function defineMacro<P extends ParamSpec, T extends MacroTarget>(
  def: MacroDefinition<P, T>,
): MacroDefinition<P, T> {
  return def;
}
