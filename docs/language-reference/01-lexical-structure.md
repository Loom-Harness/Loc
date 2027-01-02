# 1. Lexical structure

The tokens and file-level structure beneath every other chapter: comments, identifiers, literals and how their delimiters are stripped, the soft-keyword rule that lets reserved words double as field names, and multi-file source via `import`. Reach for it when a name won't parse, a string survives onto the wire differently than you wrote it, or you're splitting a project across files.

> **Grammar:** `ID`, `STRING`, `INT`, `DECIMAL`, `DURATION`, `TRACE_ID`, `TEMPLATE_FULL`/`_START`/`_MIDDLE`/`_END`/`_FORMAT` (terminals), `WS`/`SL_COMMENT`/`ML_COMMENT` (hidden), `Model`, `ImportStmt`, `SoftKeywordsExceptSort`, `NameCore`, `Name`, `LooseName`, `Word` · **Validators:** `value-menus.ts` · **Docs:** [`../stdlib.md`](../stdlib.md)

Whitespace and comments are hidden terminals — ignored between tokens — so layout is free.

## Separators

Separators are regular.  In every **block** (a `{ }` that declares fields, settings, rules, enum values, arms or clauses) the comma between members, and a trailing one, is **optional and carries no meaning**, so `aggregate Order { qty: int, total: money }` and the newline-separated spelling parse identically; this holds for `user` fields, `valueobject` / `aggregate` / entity-part members, `event` and `payload` fields, `permissions`, `menu`, `migration`, `match` arms, and the property blocks (`page`, `state`, `theme`, `requirement`, `policy`, `seed`, `projection`, `solution`, `testCase`, `retrieval`, `api`, `resource`, `storage`, `channel`, `channelSource`, `timerSource`, `deployable`, `auth` `claims`, and `ui: X { … }` bindings).  One block that uses the comma after some members and not after others draws the warning `loom.block-comma-mixed`.  The property blocks take their clauses in any order; `loom.block-key-missing` reports an absent required clause.  A clause, a field modifier or a header item that holds one value is written once wherever it stands: a second one is `loom.block-key-duplicate`, also when it says the same (`persistedAs: state persistedAs: eventLog`, `is softDeletable, softDeletable`).  In a **value list** (`( )`, `[ ]`, parameters, call and macro arguments, `sensitive( )`, `unique( )`, `implies [ ]`) the comma is required between items and a trailing one is allowed.  A list setting with two or more items is bracketed — `serves: [A, B]`, `carries: [E, F]`, `contexts: [A, B]` — so a list comma never sits beside a block comma; with one item the brackets may be left off (`contexts: C`, `resources: ordersState`, `carries: E`). A call statement takes named arguments like a call expression (`this.bump(by: 1)`).  There is no `;` statement separator anywhere in the language.

## `=`, `:=` and `:`

`=` defines a name, `:=` changes a stored value, `:` gives a type or fills in a value inside something that is built.

```ddd
projection Totals {
  orders: int                          // `:`: the field's type
  from Order as o
  select orders = count()              // `=`: the column `orders` is defined as this value
}
```

```ddd
operation ship(price: int) {
  let total = price * 2                         // `=`: the name `total` stands for this value
  status := Shipped                             // `:=`: the row's stored field changes
  paid := Money { amount: total, currency: "EUR" }  // `:`: a value of the thing being built
}
```

`==` compares. A `=` where `:=` or `==` belongs is a syntax error that names both.

## Number terminals

Two number terminals are distinguished by the dot: `INT` is `/[0-9]+/`, `DECIMAL` is `/[0-9]+\.[0-9]+/`. A third, `DURATION` (`/[0-9]+(ms|s|m|h|d)/` — `15s`, `5m`), is declared before `INT` so `15s` lexes as one token; it is accepted only as a `timerSource`'s `every:` cadence — in expressions a span is spelled `days(n)` / `hours(n)` / `minutes(n)` (see [Expressions](05-expressions.md)).

## Comments

Line (`//` to end of line) and block (`/* … */`). Both are hidden terminals (`SL_COMMENT`, `ML_COMMENT`) — stripped before parsing, so they never reach the AST and never appear in generated output. Block comments do not nest.

```ddd
// line comment — to end of line
context Orders {
  /* block comment
     spanning lines */
  aggregate Order is optimisticallyConcurrent {
    total: money   // trailing comment
  }
}
```

No generated tab: comments are discarded at the lexer, so no platform emits anything for them.

## Identifiers

`ID` is `/[_a-zA-Z][\w_]*/` — a letter or underscore, then letters, digits, or underscores. Case-sensitive: `Order` and `order` are distinct. There is no separate Unicode-identifier rule; identifiers are ASCII-word.

One neighbour to know about: `TRACE_ID` (`/[A-Za-z][A-Za-z0-9]*(-[A-Za-z0-9]+)*-[0-9]+/` — `US-001`, `AC-12`) is matched only where a trace id stands: the ids after `requirement`, `parent`, `solution`, `for`, `testCase` and `verifies`. Everywhere else the same characters are a subtraction, so `qty-1` means `qty - 1`. House style spaces binary operators.

```ddd
context Orders {
  aggregate Order is optimisticallyConcurrent {
    customerId: string     // camelCase
    order_total: money     // snake_case is admitted too
    _internalSeq: int      // leading underscore is legal
  }
}
```

Casing is **yours to choose in the source, but the backends re-case on emission** through `src/util/naming.ts` (`upperFirst` / `lowerFirst` / `snake` / `plural`). The important nuance: `upperFirst`/`lowerFirst` touch only the first character — they do **not** normalise `snake_case`. So a snake_case field name diverges across backends: TypeScript keeps it verbatim, while .NET property-cases it by uppercasing the first letter and leaving the underscore in place (`order_total` → `Order_total`), exactly as `upperFirst`'s contract states. The database column, derived via `snake`, stays `order_total` on both.

`aggregate Order has crud { order_total: money }` emits:

::: tabs backend
== node
```ts
// <context>/order.ts — TS keeps the source casing verbatim
private _order_total: Decimal;
get order_total(): Decimal { return this._order_total; }
static create(input: { order_total: Decimal }): Order { /* … */ }
```
```ts
// <context>/schema.ts — column name via snake()
order_total: numeric("order_total", { precision: 19, scale: 4 }).notNull(),
```
== dotnet
```csharp
// <Context>/Domain/Order/Order.cs — upperFirst: first char only, underscore kept
public decimal Order_total { get; private set; } = default!;
public static Order Create(decimal order_total)
{
    // …
    e.Order_total = order_total;
}
```
```csharp
// <Context>/Application/Order/Responses/OrderResponses.cs — wire record property
public sealed record OrderResponse([property: Required] Guid Id, [property: Required(AllowEmptyStrings = true)] string Order_total, [property: Required] int RowVersion);
```
::: end

The DB column is identical on both (`"order_total" DECIMAL(19, 4) NOT NULL` in each migration — `money` is `numeric(19, 4)`); only the host-language member name differs. House style is to write `camelCase` fields so the divergence never bites — but the rule above is what governs anything you do write.

## Names the generated code binds

A declaration that becomes a generated type — `aggregate`, `entity`, `valueobject`, `enum`, `event`, the payload records (`payload` / `command` / `query` / `response` / `error`) and `domainService` — may not take a name the generated backend code binds where no emitter can spell around it. Most clashes are spelled around: where a domain type shares a simple name with a framework type, the backend aliases or qualifies the framework side (`from fastapi import Request as _fastapi_Request`, `java.time.Instant` written out in full, `global::System.DateTime`), so `aggregate Request`, `aggregate Page` or `valueobject DateTime` build on every backend. What is left is a name the generated code binds on its own account: a module file the type would overwrite, a runtime type declared in the module the type lands in, a member the type cannot hold, or a language global. A domain type of that name gives one simple name two bindings, so the generated project does not build.

Such a name is refused at validation with `loom.reserved-type-name`, on every platform alike, so a model that validates stays portable across the backend matrix. Nothing is renamed or escaped; rename the declaration. A context is one folder of the generated project, so it may not be named `Host`, `Platform` or `Kernel`, the folders that hold what no context owns (`loom.reserved-context-name`).

The runtime tables Loom adds to a database carry the reserved `__` prefix (`__outbox`, `__idempotency_key`), and the CSS classes it names in the generated frontend carry `app-`.

```ddd
context Shop {
  aggregate Schema is optimisticallyConcurrent, has crud { path: string }    // error: loom.reserved-type-name
  aggregate SchemaLog is optimisticallyConcurrent, has crud { path: string } // fine
  aggregate Request is optimisticallyConcurrent, has crud { path: string }   // fine: the python routes alias FastAPI's Request
}
```

With the refusal ignored, `aggregate Schema` on node would be written to `<context>/schema.ts`, the generated Drizzle schema module of its context, and generation stops with a `two producers wrote different content to the same output path` error.

The table of refused names, each with its category, the targets and what binds it there, is `src/util/reserved-type-names.ts`. Its categories:

- **language** — a global the target language binds in every module and the emitted code calls: the TypeScript globals `Promise`, `Record`, `Date`, `JSON`, `Math`, `Object`, `String`, `Number` and `Symbol` (node).
- **generated** — a generated module, type or member the model's types share a namespace with:
  - the domain module files an aggregate of the name would overwrite: `Events`, `Ids` (node and python); `Bus`, `Dispatch`, `Entities`, `Public`, `Schema`, `Services` (node, the context's own modules beside `<context>/<aggregate>.ts`); `Errors`, `Paging`, `RepositoryPorts`, `ValueObjects` (python);
  - the runtime the generated events module declares beside every event: `DomainEvent` (node, python and Java), `DomainEventDispatcher` (node and python), `NoopDomainEventDispatcher`, `PostCommitDispatcher` (python);
  - on .NET, the `Id` member of every aggregate and the `Create` factory, which a type of that name cannot hold, and `__Row`, the nested row class of every Dapper repository (`persistence: dapper`), which hides a type of that name inside it;
  - on Elixir, the generated modules `ProblemDetails` and `<Context>.Dispatch` (the context's dispatch module, which an aggregate of that name would overwrite), and the OpenAPI schema `FileRef`.
- **import-style** — a name an emitter still spells bare where it could alias it. Such an entry is parked work with an expiry date, not a standing rule; the category has no members. `Decimal` is not refused: node spells `decimal.js`'s class through its import symbol and aliases it in a module that also binds a model type `Decimal`.

Apart from `DomainEvent`, the type every event implements in the generated events package, the Java backend binds no name a domain type cannot take: its units import every type by its single name, and where a type of the model's shares a simple name with a platform type (`Page`, `Column`, `Instant`, `String`), the unit spells the platform type fully qualified. `aggregate User` and `aggregate Create` read alike but are not alike: `User` is legal (an aggregate may be the auth principal), and `Create` is refused for good.

The table is checked against the emitters: every name they can import, annotate with, rely on from the language runtime, or declare for their own runtime is either refused or proven to build as a value object, an aggregate, an event and an enum on every backend, and on .NET also as an entity part, under both EF Core and Dapper persistence. Names that look close but are not bound in a clashing position — `Map`, `Set`, `Kernel`, `Status`, `TaskStatus`, `Row`, `GetByIdAsync`, `WaitForDatabaseAsync` — are admitted: the Dapper repositories read into `__Row` and `__<Part>Row`, a domain type named like a method of a generated class is spelled `global::` where it is a static member's receiver, and every statement of the .NET `Program.cs` sits in one block, so none of its locals is in scope anywhere else. The built-in type names (`File`, `AuditEntry`, `Money`, `bytes`, `ParseError`) are not in this table: the language owns them, and their own rules refuse or resolve them.

A few member names are refused too. No field, `derived`, operation, `create`, function or request parameter may be named `constructor`, `toString`, `valueOf`, `hasOwnProperty`, `toLocaleString`, `isPrototypeOf`, `propertyIsEnumerable` or `__proto__` (`loom.reserved-member-name`), because every JavaScript object already has those members: a request that leaves an optional `constructor` out would still read one, and be refused as mistyped. An enum value may take any of these names except `__proto__`. `prototype` is an ordinary name.

```ddd
aggregate Building is optimisticallyConcurrent, has crud { constructor: string }  // error: loom.reserved-member-name
aggregate Building is optimisticallyConcurrent, has crud { builder: string }      // fine
```

An event may not declare a field named `type` (`loom.reserved-event-field`). Every emitted event carries its own name under that key — the discriminant of the event union and of its wire form — so the field would be a second member of the same name. A name that starts with `__` is refused too: a stored event keeps its delivery's own keys under such names.

```ddd
event TypeChanged { item: Item id, type: Kind }     // error: loom.reserved-event-field
event TypeChanged2 { item: Item id, itemType: Kind } // fine
```

A union value carries its variant's name under the same key, beside the variant's own fields, and a problem document carries its URI there. So an `error` may not declare a field named `type`, and neither may a record, value object or aggregate that is a variant of a union (`loom.reserved-union-field`). A record that is no variant may.

```ddd
error OutOfStock { type: string }                    // error: loom.reserved-union-field
error OutOfStock2 { kind: string }                   // fine
payload Tag { type: string }                         // fine, until a union lists it
commandHandler Pick(c: Pick): Tag or Missing extern;  // error: loom.reserved-union-field
```

One context name is refused under the same code for a different reason: `context permissions` would make `permissions.<name>` read two ways, since `<Context>.permissions.<name>` is the qualified spelling of a context's permission. That entry is language ambiguity, not a generated-code clash, so it carries no target.

Otherwise the rule covers type names only. Any other field, parameter, operation or enum value named like a target keyword is escaped per backend instead (`class` → `class_`), never refused, and no other context or module name is in the table.

## Built-in names

The language owns the names it ships as built-in types and declarations, so no declaration may take one:

- `File`, `AuditEntry`, `bytes` — type keywords;
- `ParseError`, `ParseTarget`, `ParseFailure`, `TextParser` — the parse service ([Expressions](05-expressions.md));
- `Money`, `Currency` — the built-in money value object and its ISO 4217 enum.

```ddd
valueObject ParseError { a: int }   // error
```

```
'ParseError' is a Loom keyword, so it cannot be used as a declaration name here. Rename it — 'ParseErrorRef' or a domain-specific synonym.
```

A `Money` or `Currency` declaration is refused with its own message, which says to delete it and use the built-in. `Done`, `Rejected` and `Exhausted` are not reserved: they mean something only as the arms of a `match` on a `send`, and a declaration may use them. The full table is in [`../stdlib.md`](../stdlib.md#reserved-built-in-names).

The built-in aggregates and their companions (`DeadLetter`, `AuditEntry`, `AccessRecord`, …) are reserved too. The retired names `auditable` (capability) and `crudish` (macro) are refused with a message naming the replacement. Names of built-ins planned after version 1 are reserved now (`src/util/planned-builtin-names.ts`): page primitives such as `Calendar`, `Markdown`, `Steps`, `Tooltip`, `TreeView`, `Board` and `FilterBar` for a component, stdlib macro names for a capability, and the type names `map`, `text`, `markdown`, `geo`, `Recurrence`, `Weekday`, `TimeOfDay` and `TimeZone`.

## Literals

String, integer, decimal, boolean, `null`, plus the backtick **template string** and the `money("…")` literal. The `STRING` terminal is `/"(\\.|[^"\\])*"/` — double-quoted, standard backslash escapes.

```ddd
context Orders {
  enum Region { EU, US, UK }
  aggregate Order is optimisticallyConcurrent {
    note: string = "ships in 2-3 days"   // string literal
    qty: int = 0                          // INT
    rate: decimal = 1.5                   // DECIMAL (the dot is required)
    active: bool = true                   // boolean
    canceledAt: datetime? = null          // null
  }
}
```

**Delimiter stripping (re-quote on emission).** `STRING.value` arrives at the compiler with its quotes already removed — `"USD"` is the 3-character string `USD`, not the 5-character `"USD"`. Anything that emits a string literal must therefore **re-quote**, by convention via `JSON.stringify` or the target's equivalent. Enum members make this visible: written bare in the source, they are emitted as re-quoted string literals in the wire/DB layer.

`enum Region { EU, US, UK }` emits:

::: tabs backend
== node
```ts
// <context>/schema.ts — bare members re-quoted into a string array
export const regionValues = ["EU", "US", "UK"] as const;
```
== dotnet
```csharp
// <Context>/Domain/Enums/Region.cs — emitted as a real CLR enum, members verbatim
public enum Region
{
    EU,
    US,
    UK
}
```
::: end

Money has its own literal form, `money("10.50")` — see [Type system](04-type-system.md) — whose argument is a `STRING` (precise-decimal, never a float). It is distinct from `DECIMAL`; `1.5` is a lossy `decimal`, `money("1.50")` is precise.

**Template strings** are backtick-delimited with `{expr}` holes: `` `Order {n} for {customer.name}` ``. The lexer splits one into `TEMPLATE_FULL` (no holes) or a `TEMPLATE_START … TEMPLATE_MIDDLE* … TEMPLATE_END` sequence with an expression between each pair; a dedicated `interpolation` lexer mode keeps a hole's `}` from closing the enclosing block (which is why a hole may not itself contain a `{ }` literal). A comma at hole-paren-depth 0 begins an optional ICU format suffix (`TEMPLATE_FORMAT`): `{total, number, ::currency/USD}`. Literal braces / backticks in the text are `\{` / `\}` / `` \` ``. See [Expressions → String interpolation](05-expressions.md#string-interpolation).

## Soft keywords

Loom keeps the hard-reserved set to declaration heads, type names and expression keywords. Many words that act as keywords in one position are **soft keywords** — reserved only in the rule that uses them, and admitted as ordinary identifiers everywhere else. This is what lets a domain field be named `state`, `kind`, `payload`, `query`, `body`, `parent`, `money`, `action`, `paged`, `or`, `write`, `migration`, … without colliding with the page DSL, the storage-clause keys, the payload-family declarations, the policy verbs, or the type-carrier syntax.

**One name rule.** Every declared name (a field, parameter, operation, function, `create`, enum value, state field, `let` binder) and every read of one takes the same words, factored in the grammar as `Name` (`ID`, the soft keywords and `sort`, `notFound`, `contains`, `create`, `destroy`, `from`, `ignoring`, `page`, `await`, `where`). Three positions differ by one word each, for a real ambiguity: a parameter, member read or call label also takes `id` (`LooseName`; a field may not, `id` is the implicit identity); an assignment or call statement cannot start with `notFound` (it is the `notFound` statement); a call label is never `sort` (it is the repository read's sort slot). A member read after `.` also takes `as`, `requires` and `this`, so every aggregate stays addressable by its plural (`api.<slug>`). So a word you can declare you can read back. Type names (aggregate, value object, enum, event, record) are plain identifiers, because a type position also holds the primitive type words.

**Value menus are not keywords.** The value after `kind:`, `framework:`, `enforcement:`, `auth:`, `delivery:`, `retention:`, `persistedAs:`, `shape:`, `inheritanceUsing:`, `isolationLevel:`, `rowSecurity:` and `transactional:` is an ordinary word the validator checks against one list (`src/language/validators/value-menus.ts`), so `serializable`, `embedded` or `broadcast` are ordinary identifiers; an unknown one is `loom.value-unknown`, naming the closest match and the known values. The read level of `allow local|own on X` and the field access words (`immutable`, `protected`, `stamped`, `token`, `internal`, `secret`) stay grammar syntax: each stands where another name could.

`test/language/parsing/keyword-identifier-completeness.test.ts` pins that a declarable word is readable everywhere, and its `keyword-identifier-coverage.snapshot.json` pins each keyword's positions. A new keyword joins `SoftKeywordsExceptSort`, nothing else.

**Soft by default.** Hand-picked widenings kept losing the race against real domains — `event`, `theme`, `channel`, `document`, `node`, `platform`, `port`, `header`, `seed`, `log` were all parse errors as field names — so the rule is now the other way round: **every word keyword is a soft keyword** unless it is on the short hard list below. That covers the declaration heads (`event`, `channel`, `api`, `ui`, `workflow`, `projection`, …), every block-config key and value (`platform`, `provider`, `theme`, `react`, …) and the member modifiers (`check`, `mask`, `provenanced`, `sensitive`, …). A new keyword is soft too, unless one of the reasons below applies.

The words that are **not** field names today: `and`, `apply`, `as`, `AuditEntry`, `bool`, `datetime`, `decimal`, `DELETE`, `derived`, `else`, `emit`, `entity`, `expect`, `fail`, `false`, `File`, `for`, `function`, `GET`, `guid`, `id`, `if`, `in`, `int`, `invariant`, `json`, `let`, `long`, `match`, `not`, `now`, `null`, `on`, `operation`, `or`, `PATCH`, `persist`, `POST`, `precondition`, `private`, `PUT`, `requires`, `return`, `Self`, `string`, `test`, `this`, `true`, `unique`, `unless`, `when`, `with`. They stay hard for one of two reasons: they are types, literals, or expression / statement words (`int`, `true`, `and`, `this`, `if`, `match`, `where`, `let`, `emit`, `requires`, `precondition`, the HTTP verbs, …), where a name would make an expression or statement ambiguous; they head a member that shares a body with fields (`derived`, `operation`, `invariant`, `unique`, `function`, `entity`, `on`, `apply`, `test`, `private`), where admitting the name would turn a malformed member's real error into a vaguer one. (`enum`, `import`, `extends`, `system` and `aggregate` were also held hard until every backend escaped or renamed a field, parameter or local spelled that way; they are soft now.) Declaring a field with one of them reports `'derived' is a Loom keyword, so it cannot be used as a name here. Rename it …` on the field's own line — never the bare `Expecting token of type '}'` it used to. The list is pinned against the grammar by `test/language/parsing/reserved-field-name-widening.test.ts`.

```ddd
context Orders {
  aggregate Order is optimisticallyConcurrent {
    state: string      // `state` is the page-DSL state-block keyword — soft as a field
    kind: string       // `kind` is a `resource` clause key — soft as a field
    payload: string    // `payload` begins a PayloadDecl at context level — soft as a field
    parent: Order id?  // `parent` is the requirement-hierarchy keyword — soft as a field
    money: int         // even `money` (a primitive type / MoneyLit) is soft as a name
    write: int         // the `policy` verb — soft as a field
    migration: int     // the top-level ledger-block head — soft as a field
    policy: string     // heads `policy { … }` at context level — soft as a field
    deny: bool         // a `policy` rule effect — soft as a field
    of: string         // the `criterion X() of T` connector — soft as a field
  }
}
```

The same word, in its keyword position, is hard:

```ddd
// `state` heads a page state block; `payload` heads a top-level payload record.
payload OrderPlaced { orderId: string }   // here `payload` is the declaration keyword

ui Web {
  page Home {
    state { count: int }                  // here `state` is the state-block keyword
  }
}
```

The soft keyword set today (a name everywhere, a keyword only in its own rule): `abstract`, `action`, `adapter`, `adapters`, `against`, `aggregate`, `allow`, `api`, `app`, `apps`, `area`, `asc`, `at`, `attachment`, `audience`, `audienceClaim`, `auth`, `body`, `by`, `bytes`, `can`, `canonical`, `capability`, `carries`, `channel`, `channelSource`, `channels`, `check`, `claims`, `clientId`, `clientSecret`, `command`, `commandHandler`, `component`, `config`, `connection`, `context`, `contexts`, `covers`, `criterion`, `cron`, `date`, `delivery`, `deny`, `deployable`, `desc`, `description`, `design`, `domainService`, `dotnet`, `e2e`, `elixir`, `enforcement`, `entitles`, `enum`, `env`, `error`, `event`, `eventLog`, `every`, `exists`, `exposed`, `extends`, `extern`, `favicon`, `feliz`, `filter`, `final`, `flutter`, `form`, `frame`, `framework`, `gateway`, `gathers`, `grants`, `group`, `has`, `header`, `hosts`, `httpStatus`, `i18n`, `immutable`, `implies`, `import`, `index`, `inheritanceUsing`, `instance`, `internal`, `is`, `isolationLevel`, `issuer`, `java`, `join`, `key`, `keyPrefix`, `kind`, `label`, `language`, `literal`, `loads`, `local`, `mask`, `migration`, `mock`, `money`, `node`, `none`, `observe`, `of`, `ogImage`, `oidc`, `onCreate`, `onDelete`, `onDisclose`, `onRead`, `onUpdate`, `origins`, `own`, `paged`, `parent`, `part`, `path`, `payload`, `permissions`, `persistedAs`, `persistence`, `platform`, `plural`, `policy`, `port`, `projection`, `protected`, `provenanced`, `provider`, `published`, `python`, `query`, `queryHandler`, `rateLimited`, `raw`, `readonly`, `reply`, `requirement`, `resource`, `resources`, `response`, `retention`, `retrieval`, `roles`, `route`, `rowSecurity`, `schema`, `scopes`, `secret`, `seed`, `select`, `send`, `sensitive`, `sensitivity`, `serves`, `service`, `shape`, `share`, `slot`, `solution`, `sort`, `source`, `sql`, `stamp`, `stamped`, `state`, `step`, `storage`, `store`, `subdomain`, `subframe`, `system`, `targets`, `tenancy`, `tenant`, `term`, `testCase`, `theme`, `timerSource`, `title`, `token`, `transactional`, `ttl`, `type`, `ui`, `unchecked`, `undo`, `updated`, `use`, `user`, `using`, `valueObject`, `verifies`, `version`, `web`, `workflow`, `write`. That list is pinned against the grammar by `test/language/parsing/reserved-field-name-widening.test.ts`. The grammar rules are the source of truth.

No generated tab: soft-keyword admission is a parse-time concern; the resulting field/enum/declaration emits exactly as its non-keyword-named sibling would.

## Language version

`version N` names the language version a model is written for. It is the first statement of the root file (a file no other file imports), before every import; comments may precede it. A toolchain compiles exactly one language version, its own semver major: toolchain `0.x.y` compiles `version 0`, toolchain `1.x.y` compiles `version 1`. `ddd new` writes the line; a root file without one is accepted. `version` is a soft keyword: `x.version` and a `version: int` field still parse.

```ddd
// main.ddd
version 0
import "./orders.ddd"

system Shop {
  subdomain Sales { context Orders { /* … */ } }
}
```

There is no generated tab: the version never reaches emitted code. What it changes is the failure on a model written for another version. The line is read by a pre-scan of the source text, before any parse, so a mismatch is the file's only diagnostic and the loader does not follow its imports:

```
main.ddd:1:1 error: main.ddd is written for language version 1; this toolchain compiles version 0.  Upgrade the toolchain to compile it.
```

| Code | When |
|---|---|
| `loom.version-mismatch` | The file names a version other than the toolchain's. `ddd diff` against a baseline of another version refuses with it. |
| `loom.version-misplaced` | The line comes after an import or a declaration. |
| `loom.version-repeated` | A file states its version twice. |
| `loom.version-not-root` | The line stands in a file another file imports. |

## `import` & multi-file source

`ImportStmt` is `'import' path=STRING ';'?` — a path-based include of another `.ddd` file, resolved **relative to the importing file** (`"./shared/money.ddd"` against that file's directory). Imports come before the model members (after the `version` line in a root file); an import after a declaration is `loom.import-misplaced`. `import` is a soft keyword: it heads an import only at the top of a file, and `import: string` is a valid field. An import that names no file is `loom.import-not-found`, reported on the `import` statement with the absolute path the loader tried; one that leads back to a file that imports it is `loom.import-cycle`, with the chain.

```ddd
// main.ddd
import "./shared/money.ddd"
import "./orders.ddd"

system Shop {
  subdomain Sales { context Orders { /* … */ } }
}
```

```ddd
// shared/quantity.ddd — declared at model root: ambient across the whole project
valueObject Quantity { amount: decimal, unit: string }
enum Region { EU, US, UK }
```

```ddd
// orders.ddd
context Orders {
  aggregate Order is optimisticallyConcurrent {
    stock: Quantity      // root-level Quantity resolves here, across files
    region: Region
  }
}
```

Semantics:

- **Imports are file-loading, not visibility.** The CLI's project loader walks the import graph transitively from the entry file (conventionally `main.ddd`) and registers every reachable document with one shared global scope; the rest of the pipeline sees one merged model. There is no autodiscovery — a `.ddd` file nobody imports is not part of the project.
- **Ambient (model-root) vs context-local.** `valueObject`, `enum`, the `payload` family, `capability`, expression-form `function`, and `component` may be declared at the model root. Those form an implicit shared kernel, visible from every file: root value objects, enums and payloads resolve into every context's type space, and root components into every page body of every ui (a ui-scoped component of the same name shadows the root one — [`../page-metamodel.md`](../page-metamodel.md)). Aggregates, events, repositories, projections, workflows, handlers and policies stay inside their `context`.
- **Also allowed at the root:** `system`, `subdomain`, `context`; the deployment-shape members `deployable`, `storage`, `resource`, `channelSource`, `ui`, `theme`, `user`, `auth`, `api` and `test e2e`, which compose into the project's single `system`, so deployment can live in its own file; a `migration "…" { … }` block; a `language` block ([The language dictionary](24-language-dictionary.md)); the traceability declarations (`requirement` / `solution` / `testCase`); and a `test "…" for <Subject>`. `roles`, `i18n`, `timerSource` and a service principal (`user Name { role: … }`) stand inside `system { … }` only.
- **Uniqueness is project-wide** for root-level value object and enum names, the system name, context names and top-level `function` names (`loom.duplicate-toplevel-function`). The root's value objects, enums and payload records are one type-name namespace, checked as it would be inside a context. A context's aggregate, value object, enum, event or record that takes the name of a root-level value object, enum or record is an error (`loom.duplicate-context-type`; `loom.valueobject-shadows-root` / `loom.enum-shadows-root` for two of one kind).
- **Other contexts.** `import` does not widen what one context sees of another: a declaration of another context is written qualified (`customer: Customers.Customer id`), and only the ids and `published` declarations are usable ([Foreign names](02-systems-and-topology.md#foreign-names), [Published declarations](02-systems-and-topology.md#published-declarations)).
- `generate system <main.ddd>` is the multi-file-aware entry point ([`../tools.md`](../tools.md)).
- Every `ddd` command that takes a model loads the entry file's import graph, in its human and `--json` forms alike. A toolkit or MCP call that is handed a source alone follows no import and refuses one (`loom.import-unread`).

No generated tab: `import` shapes which documents compose into the model; the emitted code is identical to writing the same declarations in one file.
