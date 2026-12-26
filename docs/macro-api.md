# Macro authoring API

Macros are compile-time `has <name>(...)` header items that splice
declarations into the host AST before lowering.  Every shipped stdlib
macro (see [`scaffold-macros.md`](scaffold-macros.md)) is written
against this API; future project-local macros will use the same
surface.

This doc is the **authoring reference** — what types and helpers the
API exposes.  For each macro's source-equivalent and intent, see
`scaffold-macros.md`.

## Where macros live

| Source | Discovery |
|---|---|
| **Stdlib** | `src/macros/stdlib/**/*.macro.ts` (grouped in a subdirectory such as `scaffold/` or `softDelete/`, or a single file such as `crud.macro.ts`). Registered once at toolchain boot by `loadStdlibMacros()` in `src/macros/stdlib/index.ts`. |
| **Project-local** | The registry (`src/macros/registry.ts`) accepts user-supplied `MacroDefinition`s via `registerMacro(...)`.  A workspace-level auto-discovery seam under `.loom/macros/*.js` is documented in the registry's header comment but **not yet wired** to the CLI / LSP boot path — today the only way to add a macro is to drop it into `src/macros/stdlib/` and rebuild the toolchain. |

The shape of a macro module is the same in both cases.  Each macro
file default-exports a single `defineMacro({ ... })` call.

## The entry point

```ts
import { defineMacro } from "../../api/index.js";

export default defineMacro({
  name: "<macro-name>",
  target: "aggregate" | "ui" | "context" | "api",
  apiVersion: 1,
  description: "<one-line>",
  params: { /* declared parameters, see below */ },
  expand(ctx) {
    // Inspect ctx.target, build AST fragments via factories,
    // return them. The expander splices them into the host's
    // members[] array.
  },
});
```

`defineMacro` is an identity function — its only role is to infer
the `ExpandContext` type so `ctx.args` is typed against the declared
`params`.

## `target` — which host the macro attaches to

The four host kinds:

| Target | Host AST node | What the macro returns |
|---|---|---|
| `"aggregate"` | `Aggregate` | `AggregateMember[]` — properties, operations, invariants, capability declarations. |
| `"context"` | `BoundedContext` | `ContextMember[]` — aggregates, repositories, workflows, views, capability declarations, value objects, enums. |
| `"ui"` | `Ui` | `UiMember[]` — pages, components, menu blocks, helper imports. |
| `"api"` | `Api` | `Route[]` — `route <METHOD> <path> -> Context.Handler` / `send Context.Record` bindings, spliced into the api's `routes[]` (`routes`, `pagedRoute`). |

The expander rejects a macro applied at the wrong target with a
validator error pointing at the `has` item.

## `params` — typed parameter declarations

```ts
params: {
  modules:    { kind: "refList", of: "Module" },
  contexts:   { kind: "refList", of: "BoundedContext", default: [] },
  prefix:     { kind: "string", default: "" },
  audited:    { kind: "bool", default: true },
}
```

Each value is a `ParamType`:

| `kind` | Runtime type in `ctx.args` | Notes |
|---|---|---|
| `"string"` | `string` | Optional `default`. |
| `"bool"` | `boolean` | Optional `default`. |
| `"int"` | `number` | Optional `default`. |
| `"ref"` | the AST node it points at | `of:` is the declared kind. Add `optional: true` to allow it to be missing. |
| `"refList"` | `readonly Node[]` | Defaults to `[]` when omitted. |

`ref` / `refList`'s `of:` selects the AST kind the validator will
cross-reference the argument against (`NamedDeclKind` in
`src/macros/api/define.ts`).  Accepted values:

```
Aggregate | Subdomain | BoundedContext | Workflow | ValueObject | EnumDecl
  | Criterion | Policy
```

`Policy` resolves the FUNCTION form only (`policy Name(): bool = …`) —
never the anonymous `policy { … }` block, which has no
name to call and is not a boolean gate.  It is what lets a macro splice
an authorization gate into a body it owns: see
`crud(requires: <Policy>)` in
[`scaffold-macros.md`](scaffold-macros.md#requires--gating-the-emitted-members).
Note that `requires` is admissible as a macro-arg NAME (and only there —
`MacroArgName` in the grammar), so the parameter can be spelled with the
same word the gate itself uses.

A user-typed `has myMacro(target: NonExistent)` errors at parse
time with the same "no such X" diagnostic any other reference would.

## `expand(ctx)` — the body

```ts
expand({ target, args, origin, invokeMacro, warn, error, sibling, facts }):
  (MemberTypeOf[T] | ContextMember)[]
```

| Field | Meaning |
|---|---|
| `target` | The host AST node (typed against `MacroTarget`). |
| `args` | Parsed, type-checked, default-filled argument bag. |
| `origin` | Opaque tag attached to every synthesised member by the factories so diagnostics on synthesised code point back at the `with` call site: a check that fails inside a synthesised body is reported on the macro's name in that clause, with `(in code synthesised by '<macro>')` appended to its message. |
| `invokeMacro(name, { target, args? })` | Programmatic invocation of another registered macro.  Used by composer macros (`scaffoldContext` calls `scaffoldAggregate`; a context `softDelete` calls `softDelete` per aggregate).  The returned nodes are tagged with the passed target, not the caller's host — splice-time descendant checks reject inside-out invocation (an aggregate macro can't call a context macro). |
| `warn(code, message)` / `error(code, message)` | Report a `loom.*` warning or error against the `with` call.  The code needs a catalog entry like any other. |
| `sibling(node)` | Mark `node` as a declaration emitted **beside** the host: the expander splices it into the host aggregate's context and expands its own `with` clause once.  See [Sibling emission](#sibling-emission). |
| `facts` | Workspace facts read off the model's written declarations: `tenancyRegistry` (the `tenancy using <Registry>` name) and `userIdType` (the `user { id: <T> }` type). |

The returned array's element type is enforced at the TS level:
`target: "aggregate"` requires `AggregateMember[]`, `"ui"` requires
`UiMember[]`, etc.

## Factory functions

AST construction must go through the factories so synthesised nodes
carry `origin` metadata.  The full surface is `src/macros/api/`:

### `factories.ts` — domain-side AST nodes

| Helper | Builds |
|---|---|
| `field(name, type, opts?)` | A `Property` with optional `provenanced`, `access` modifier. |
| `operation(name, params, body, opts?)` | A public domain operation. |
| `param(name, type)` | A `Parameter` for an operation. |
| `primType(kind)` | A primitive `TypeRef` (`"string"`, `"int"`, `"datetime"`, …). |
| `namedType(name, opts?)` | A type reference by name (enum / value object); `paged: true` builds `<Name> paged`. |
| `idRef(name, opts?)` | An `X id` type reference to the aggregate `name`; `opts.array` / `opts.optional` add `[]` / `?`. |
| `selfRef(opts?)` | The `Self` type, rewritten to the host aggregate at splice time — only meaningful in a capability body (`parent: Self id?`). |
| `thisRef()` | The expression `this`. |
| `nameRef(name)` | A bare name reference (for `magic` identifiers like `currentUser`). |
| `memberAccess(receiver, member, opts?)` | A `recv.member` expression; pass `call: true` for `recv.member()` calls.  An `args` entry `{ name, value }` is a named argument (`Item.getBy(sku: s)`). |
| `not(expr)` | The expression `!e`. |
| `nullLit()` | The literal `null`. |
| `assignStmt(target, value)` | `target := value` (target is a single identifier). |
| `assignStmtPath(path, value)` | `path := value` for a path expression. |
| `ifLetStmt(name, source, thenBody, elseBody)` | `if let <name> = <source> { … } else { … }` — the single-row lookup that binds its hit in the then-branch. |
| `notFoundStmt(detail?)` | `notFound` / `notFound "<detail>"` — ends a workflow / handler body with the standard 404. |
| `requiresStmt(expr)` | `requires <expr>` — the in-body 403 authorization gate.  The ONLY surface a macro-emitted aggregate `create` / `destroy` has for one: neither carries a header `requires` clause.  Pair it with `callExpr(policyName, [])` for `requires <Policy>()`. |
| `contextFilter(expr)` | A `filter <expr>` aggregate / context member. |
| `contextStamp({ onCreate?, onUpdate? })` | One `stamp onCreate { … }` / `stamp onUpdate { … }` member per non-empty event. |
| `applyCapability(cap)` | An `is <Cap>` capability application on the host (`unfold` prints it in the header): the expander resolves the declared capability and splices its members in (at context scope, into every aggregate). |
| `aggregate(name, members, opts?)` | A whole `aggregate` declaration for a `context`-target macro; `opts.is` lists its `is` capabilities (applied by the expander like hand-written ones). |
| `enumDecl(name, values)` | An `enum` declaration. |
| `invariant(name, expr)` | An `invariant [<name>:] <expr>` aggregate member. |
| `policyFn(name, params, body)` | A named policy function `policy <Name>(<params>): bool = <body>`. |
| `policyBlock(rules, opts?)` | A `policy [<name>] { … }` block; each rule is a `{ kind: "row", verb?, target, binding, where }` row rule or a `{ kind: "level", write?, level, target, when? }` level rule. |
| `existsExpr(aggregate, binding, where)` | `exists <Aggregate> as <binding> where <where>`. |
| `paren(expr)` | `( <expr> )` — explicit grouping for an operand the enclosing operator would rebind. |
| `selfId()` | `id` — the enclosing aggregate's own identity. |
| `create(params, body, opts?)` / `destroy(body?, opts?)` | A `create` factory / `destroy` terminator; omit `opts.name` for the canonical one. |
| `eventDecl(name, fields)` / `emitStmt(event, fields)` | An `event` declaration / an `emit <Event> { … }` statement. |
| `matchStmt(subject, arms, elseBody?)` | A statement `match` with one arm per union variant. |
| `letStmt(name, expr)` / `callStmt(path, args?)` / `returnStmt(expr)` | `let`, a bare method-call statement, and `return`. |
| `objectLit(fields)` | An object literal `{ field: <expr>, … }` (the argument of `<Agg>.create({ … })`). |
| `cloneTypeRef(t)` / `cloneTypeHead(t)` / `cloneExpr(e)` | Rebuild a source type / one union variant / expression through the factories so it re-links after splicing. |

### CQRS, payload and route builders

Used by the context- and api-target scaffold macros.

| Helper | Builds |
|---|---|
| `commandHandler(name, params, body, opts?)` | An application-layer `commandHandler` context member (`opts.returnType` optional). |
| `queryHandler(name, params, returnType, body)` | A `queryHandler` context member; the return type is required. |
| `payload(name, fields)` / `command(name, fields)` / `query(name, fields)` / `response(name, fields)` | The `payload` / `command` / `query` / `response` record kinds. |
| `singletonProjection(name, source, alias, members, selects, opts?)` | A keyless query-time `projection` returning one row (`opts.where`, `groupBys`, `gate`). |
| `handlerRef(context, handler)` | A `Context.Handler` reference, the target of a route. |
| `route(method, path, target)` | A `route <METHOD> <path> -> Context.Handler` api member (`path` unquoted). |
| `sendRoute(method, path, context, record)` | A `route <METHOD> <path> send Context.Record` api member: the request carries the record, whose one handler catches it. |
| `apiReadFields(agg)` / `apiReadFieldsOf(members, …)` | The response field list of an aggregate / entity part, with no `id` row. |

### `ui-factories.ts` — UI-side AST nodes

| Helper | Builds |
|---|---|
| `page(name, props)` | A `Page` declaration. |
| `routeProp(s)` / `bodyProp(expr)` / `pageMenuMeta(entries)` | Props inside a page. |
| `callExpr(target, args)` | A page element with braces when `target` is a built-in primitive (`Stack { … }`, `Heading { … }`), else a call expression. |
| `stringLit(s)` / `boolLit(b)` | Literal expressions. |
| `nameRefExpr(name)` | A bare-name reference expression. |
| `area(name, members)` | An `area` grouping pages. |
| `intLit(n)` / `listLit(items)` / `nowExpr()` | Integer, list-literal and `now()` expressions. |
| `lambda(param, body)` | A one-parameter lambda. |
| `binaryExpr(head, op, rest)` / `ternaryExpr(cond, a, b)` / `matchExpr(arms)` | Binary, ternary and `match` expressions. |

### Inspection helpers

| Helper | Returns |
|---|---|
| `targetFields(agg)` | Plain `Property[]` on the aggregate (excludes containments, derived, operations, entity parts, tests). |
| `writableUpdateFields(agg)` | Subset of `targetFields` suitable for `update(...)` operation parameters — applies the access-modifier matrix (excludes `immutable` / `managed` / `token` / `internal`; keeps `secret`).  See [domain modeling § Access modifiers](language-reference/03-domain-modeling.md#access-modifiers). |
| `writableCreateFields(agg)` | Subset suitable for `create(...)` — keeps `immutable`, excludes `managed` / `token` / `internal`. |
| `createInputProperties(agg)` | The properties a create's input record carries (narrowed the way the IR narrows a declared factory). |
| `entityPartNames(agg)` / `containmentOf(member, partNames)` | The aggregate's entity-part names / the containment a member declares. |
| `aggregatesIn(ctx)` | All aggregates in a bounded context. |
| `workflowsIn(ctx)` | All workflows in a bounded context. |
| `originOf(node)` | The `OriginToken` for a synthesised node (or `undefined` for user-written code).  Used by composer macros to filter out macro-synthesised fields when scanning the host. |

## Macro or capability?

Write a **capability** when the feature is fields plus read/save-path hooks
(`filter`, `stamp`) — it needs no TypeScript and stays a pure mixin.  Write a
**macro** when it adds declarations or behaviour (operations, aggregates,
events, policies, workflows, pages).  When a feature needs both, pair them
(`is softDeletable has softDelete`).  The full table, and the one built-in that
combines both under a single name (`shareable`), is in
[`capabilities.md`](capabilities.md#relationship-to-macros).

## When macros run

Macro expansion is **AST phase ②**, between parse and scope/link
(see [`technical.md`](technical.md)).  Implications:

- Macros see the **raw AST**, before name resolution or type
  inference.  References inside a `has X(...)` arg are
  resolved by the validator *before* expansion via the param
  kind (`ref`/`refList`), so `target` and `args` are already
  pointing at concrete AST nodes.
- Synthesised members participate in scope computation, so other
  declarations can reference them by name.
- Macros do NOT see IR.  A macro that needs to know an aggregate's
  fields inspects `target.members` (AST), not `AggregateIR.fields`.
  Use the inspection helpers (`targetFields`, etc.) for this.

## Sibling emission

A macro writes into the host that carries its `with`, or emits **siblings** next
to it.  Only an aggregate inside a context has a place for siblings (its
context); a sibling from any other host is refused with
`loom.macro-escapes-host`.

```ts
export default defineMacro({
  name: "noted",
  target: "aggregate",
  marker: true,
  expand: (ctx) => [
    ctx.sibling(aggregate(`${ctx.target.name}Note`, [field("text", primType("string"))])),
  ],
});
```
```ddd
context C {
  aggregate Doc is optimisticallyConcurrent, has noted { title: string }
  // unfolds to, beside Doc:
  aggregate DocNote is optimisticallyConcurrent { text: string }
}
```

- A sibling is named per host (prefixed with the host's name), so two
  expansions never emit the same declaration and expansion order never matters.
- Siblings splice override-by-name: a declaration the context authors under the
  same name wins, so an unfolded sibling is kept as written.
- `marker: true` keeps the macro's name as the host's capability tag, the way a
  same-named marker capability records it.  `unfold` keeps a marker macro's
  `with` and prints only the siblings the context does not already declare.

## Composability

Composer macros call leaf macros via `invokeMacro`.  The rule is
**outside-in only**:

- A `context` macro can call an `aggregate` macro against each
  child aggregate (a context `softDelete` calls `softDelete`
  per aggregate).
- A `ui` macro can call other `ui` macros (`scaffold` calls
  `scaffoldSubdomain`).
- An `aggregate` macro **cannot** call a `context` macro — the
  expander's splice-time descendant check rejects it.

The factories tag each returned node with the **invocation's** target,
not the caller's.  So when a context `softDelete` runs at context
scope and calls `softDelete` against a child aggregate, the
returned `AggregateMember[]` is spliced into that aggregate, not the
context.

## Worked example

A trivial trait macro that adds a `tag: string` field to every host
aggregate:

```ts
import {
  defineMacro,
  field,
  primType,
} from "../../api/index.js";

export default defineMacro({
  name: "tagged",
  target: "aggregate",
  apiVersion: 1,
  description: "Adds a `tag: string` field to the host aggregate.",
  expand({ target }) {
    if (target.members.some(m => m.$type === "Property" && m.name === "tag")) {
      return []; // idempotent — don't double-add
    }
    return [field("tag", primType("string"))];
  },
});
```

Usage:

```ddd
aggregate Order is optimisticallyConcurrent, has tagged {
  total: int
}
```

…lowers to:

```ddd
aggregate Order is optimisticallyConcurrent {
  total: int
  tag: string                          // <- spliced by `tagged`
}
```

## Cross-references

- [`scaffold-macros.md`](scaffold-macros.md) — the stdlib macros
  this API ships.  Read those for examples of every helper in use.
- [`capabilities.md`](capabilities.md) — the `filter` / `stamp` /
  `is` surface that `contextFilter` / `contextStamp` /
  `implementsCapability` factories emit.
- [`technical.md`](technical.md) — phase ② macro expansion in the
  compiler pipeline.
- [`language.md`](language.md) — the `has <macro>(...)` header item
  surface (where macros are invoked).
