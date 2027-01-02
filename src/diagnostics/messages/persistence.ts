// The `persistence` family of the diagnostic-message catalog: repositories, reads, criteria, retrievals, unique keys and table naming.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.  A code with a brand-new first segment adds
// that segment to the family it belongs with.

import { didYouMean, type MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = [
  "repo",
  "repository",
  "find",
  "findall",
  "retrieval",
  "criterion",
  "filter",
  "unique",
  "index",
  "saving",
  "save",
  "persisted",
  "column",
  "exists",
  "history",
] as const;

export const messages = {
  // ----------------------------------------------------------------------
  // src/language/validators/repository-name.ts
  // ----------------------------------------------------------------------
  "loom.repository-name-taken": (p: {
    name: unknown;
    holder: unknown;
    aggregate: unknown;
    ctxName: unknown;
  }) =>
    `${p.holder} takes the name '${p.name}', which aggregate '${p.aggregate}' of context ` +
    `'${p.ctxName}' is read through (\`${p.aggregate}.all()\`), so '${p.aggregate}' would get ` +
    `no repository, handlers or routes.  Rename one of the two.`,
  // ----------------------------------------------------------------------
  // src/ir/validate/checks/save-precondition-checks.ts
  // ----------------------------------------------------------------------
  "loom.save-precondition-expr-invalid": (p: {
    aggregate: unknown;
    event: unknown;
    part: unknown;
  }) =>
    `${p.aggregate}: \`precondition ${p.event}\` uses ${p.part}, which has no SQL form. A save-time ` +
    "precondition is checked in the guarded UPDATE / DELETE itself, so it may read only " +
    "`persisted.<field>`, the writer's fields (bare or `this.<field>`), literals, enum values and " +
    "the comparison, boolean and arithmetic operators. Check anything else in the operation body " +
    "with an in-body `precondition`.",
  "loom.save-precondition-token-ambiguous": (p: { aggregate: unknown; fields: unknown }) =>
    `${p.aggregate}: its save-time preconditions read more than one \`token\` field through ` +
    `\`persisted\` ('${p.fields}'). The token a precondition compares is the one a write carries ` +
    "as `If-Match` and a read answers as `ETag`, so an aggregate has at most one. Compare a " +
    "single token field, or make the others ordinary fields.",
  "loom.save-precondition-error-has-fields": (p: {
    aggregate: unknown;
    event: unknown;
    error: unknown;
  }) =>
    `${p.aggregate}: \`precondition ${p.event} … else ${p.error}\` names an error that declares fields. ` +
    "The guarded write learns only that it matched no row, so nothing can fill them. " +
    `Name an error with no fields (\`error ${p.error} {}\`), or drop the \`else\` to answer the ` +
    "stdlib `ConcurrencyConflict` (409).",
  "loom.save-precondition-event-sourced": (p: {
    aggregate: unknown;
    event: unknown;
    capability?: unknown;
  }) =>
    (p.capability
      ? `${p.aggregate}: capability '${p.capability}' brings \`precondition ${p.event}\` to event-sourced aggregate '${p.aggregate}'. `
      : `${p.aggregate}: \`precondition ${p.event}\` on an event-sourced aggregate. `) +
    "A save-time precondition guards an UPDATE or DELETE of the stored row, and an event-sourced " +
    "aggregate (`persistedAs: eventLog`) has none: it appends events, and its stream version is its " +
    "concurrency control. " +
    (p.capability
      ? `Apply '${p.capability}' to the aggregates that keep a stored row (\`aggregate X is ${p.capability}\`) instead of the whole context.`
      : "Check the condition in the operation body (`precondition <expr>`) instead."),
  "loom.save-precondition-unknown-error": (p: {
    aggregate: unknown;
    event: unknown;
    error: unknown;
  }) =>
    `${p.aggregate}: \`precondition ${p.event} … else ${p.error}\` names no \`error\` in scope. ` +
    `Declare \`error ${p.error} { … }\` in the context, or drop the \`else\` to answer the ` +
    "stdlib `ConcurrencyConflict` (409).",
  // ----------------------------------------------------------------------
  // src/language/validators/repo-verbs.ts
  // ----------------------------------------------------------------------
  "loom.repo-get-criterion": (p: { receiver: unknown; ref: unknown }) =>
    `'${p.receiver}.get(${p.ref})': 'get' loads one row by its id, and '${p.ref}' is a criterion. ` +
    `Read the first match with '${p.receiver}.find(${p.ref})', or every match with ` +
    `'${p.receiver}.all(${p.ref})'.`,
  "loom.repo-get-criterion#retrieval": (p: { receiver: unknown; ref: unknown }) =>
    `'${p.receiver}.get(${p.ref})': 'get' loads one row by its id, and '${p.ref}' is a retrieval, ` +
    `which selects a list. Run it with '${p.receiver}.all(${p.ref})'.`,
  "loom.repo-find-retrieval": (p: { receiver: unknown; ref: unknown }) =>
    `'${p.receiver}.find(${p.ref})': '${p.ref}' is a retrieval, which selects a list of rows — run it ` +
    `with '${p.receiver}.all(${p.ref})'. 'find' takes an id or a criterion.`,
  "loom.repo-all-arg": (p: { receiver: unknown }) =>
    `'${p.receiver}.all(…)' takes a criterion or a retrieval reference ('Active', 'InRegion(r)'), ` +
    "or nothing for the whole collection — not an inline predicate. Declare the predicate as a " +
    "'criterion' and pass its name.",
  "loom.repo-sort-placement": (p: { receiver: unknown; verb: unknown }) =>
    `'sort:' on '${p.receiver ? `${p.receiver}.` : ""}${p.verb}(…)' is never read: it belongs to a ` +
    "repository read over a criterion — '<Aggregate>.all(<Criterion>, sort: [field desc])' — or to an " +
    "in-memory multi-key sort — 'xs.sortBy(sort: [field, other desc])'. A call on an api sorts its page " +
    "with 'sortKey:' (the field's name) and 'sortDir:' (\"asc\" or \"desc\").",
  "loom.repo-sort-placement#retrieval": (p: { receiver: unknown; ref: unknown }) =>
    `'${p.receiver}.all(${p.ref}, sort: …)': '${p.ref}' is a retrieval, which declares its own ` +
    "'sort:'. Change the order on the retrieval, or pass a criterion.",

  // ----------------------------------------------------------------------
  // src/language/validators/repo-key-lookup.ts
  // ----------------------------------------------------------------------
  "loom.repo-key-not-unique": (p: {
    repo: unknown;
    verb: unknown;
    cols: unknown;
    agg: unknown;
    declared: unknown;
    suggestion: unknown;
  }) =>
    `'${p.repo}.${p.verb}(${p.cols})': (${p.cols}) is not a declared unique key of '${p.agg}'. ` +
    (p.declared
      ? `Its unique keys are ${p.declared}.${p.suggestion ? ` Did you mean '${p.repo}.${p.verb}(${p.suggestion})'?` : ""} `
      : `'${p.agg}' declares no 'unique (…)' key. `) +
    `'${p.verb}' reads ONE row by a natural key, so its named arguments must equal a ` +
    `'unique (…)' tuple — otherwise two rows can share the key and the read returns whichever ` +
    `the database yields first. If these are fields that identify one row, declare 'unique (${p.cols})' on '${p.agg}'; otherwise read a list with ` +
    `'${p.repo}.all(<Criterion>)'.`,
  "loom.repo-key-incomplete": (p: {
    repo: unknown;
    verb: unknown;
    agg: unknown;
    tuple: unknown;
    missing: unknown;
  }) =>
    `'${p.repo}.${p.verb}' names part of the unique key (${p.tuple}) of '${p.agg}' but not ` +
    `${p.missing}. Every column of the tuple is required: a partial key can match many rows.`,
  "loom.repo-key-incomplete#positional": (p: { repo: unknown; verb: unknown; agg: unknown }) =>
    `'${p.repo}.${p.verb}' takes NAMED arguments, one per column of a declared unique key of ` +
    `'${p.agg}' ('${p.repo}.${p.verb}(<column>: value)'); a positional argument names no column.`,

  // ----------------------------------------------------------------------
  // src/language/validators/criterion.ts
  // ----------------------------------------------------------------------
  "loom.criterion-alias-collision": (p: { name: unknown; alias: unknown }) =>
    `criterion '${p.name}' binds the candidate alias '${p.alias}', but a parameter of the same name already exists — rename one so a bare '${p.alias}' is unambiguous.`,
  "loom.criterion-unsupported-target": (p: { name: unknown }) =>
    `criterion '${p.name}' has an unsupported candidate type. v1 supports 'of <Aggregate>' (a predicate over that aggregate) or 'of bool' (a pure ambient predicate); predicates over primitives / value objects / enums are reserved for the forthcoming 'from <Criterion>(args)' parameter-binding surface.`,
  "loom.criterion-impure#member-call": (p: { name: unknown; member: unknown }) =>
    `criterion '${p.name}' is impure: it calls the operation '${p.member}'. Criteria are pure predicates — write the condition itself over the row's fields ('n > 3').`,
  "loom.criterion-impure#free-call": (p: { name: unknown; headName: unknown }) =>
    `criterion '${p.name}' is impure: it calls the operation '${p.headName}'. Criteria are pure predicates — write the condition itself over the row's fields ('n > 3').`,
  "loom.criterion-cycle": (p: { name: unknown }) =>
    `criterion '${p.name}' is part of a reference cycle. A criterion may not (transitively) reference itself.`,
  "loom.criterion-retrieval-name-clash": (p: { name: unknown; context: unknown }) =>
    `retrieval '${p.name}' has the same name as a criterion in context '${p.context}'. ` +
    `A criterion and a retrieval may not share a name — rename one (e.g. the retrieval ` +
    `to '${p.name}Sorted').`,
  "loom.criterion-arity": (p: {
    argc: unknown;
    name: unknown;
    want: unknown;
    want2: unknown;
    got: unknown;
    got2: unknown;
  }) =>
    p.argc
      ? `criterion '${p.name}' expects ${p.want} argument${p.want2}; reference it as '${p.name}(…)'.`
      : `criterion '${p.name}' expects ${p.want} argument${p.want2}, but ${p.got} ${p.got2} supplied.`,
  "loom.criterion-target-mismatch": (p: {
    name: unknown;
    critCandidateName: unknown;
    hostName: unknown;
  }) =>
    `criterion '${p.name}' is over '${p.critCandidateName}', but it is used here against '${p.hostName}'. A criterion can only filter the aggregate it is declared 'of'.`,

  // ----------------------------------------------------------------------
  // src/language/validators/structural.ts
  // ----------------------------------------------------------------------
  // --- the M-T9.56 drain of `structural.ts` -------------------------------
  "loom.unique-on-event-sourced": (p: { how: unknown; name: unknown }) =>
    `\`unique (...)\` on ${p.how} aggregate '${p.name}' is not supported — uniqueness is enforced by a DB unique index, which needs a single relational table to constrain.`,
  "loom.unique-duplicate-column": (p: { name: unknown; col: unknown }) =>
    `\`unique\` on aggregate '${p.name}' lists column '${p.col}' twice.`,
  "loom.unique-unknown-field": (p: { name: unknown; col: unknown; known: unknown }) =>
    `\`unique\` on aggregate '${p.name}' references unknown field '${p.col}'. Known fields: ${p.known}.`,
  "loom.unique-collection-field": (p: { col: unknown; name: unknown }) =>
    `\`unique\` column '${p.col}' on aggregate '${p.name}' is a collection; a uniqueness key must list single-valued fields.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/structural-checks.ts
  // ----------------------------------------------------------------------
  "loom.unique-valueobject-field": (p: { col: unknown; name: unknown }) =>
    `\`unique\` column '${p.col}' on aggregate '${p.name}' is a value object, which ` +
    `stores as several columns — a uniqueness key must list single-column ` +
    `(scalar / enum / id) fields.`,
  "loom.unique-tpc-not-hierarchy-wide": (p: {
    name: unknown;
    columns: unknown;
    concretes: unknown;
  }) =>
    `\`unique (${p.columns})\` on abstract aggregate '${p.name}' (\`inheritanceUsing: { ${p.name}: ownTable }\`) is ` +
    `enforced per concrete table (${p.concretes}) — each subtype rejects its own duplicates, but ` +
    `the same value can still exist once in EACH sibling table.  If the key must be unique ` +
    `across the whole hierarchy, map it to one shared table: \`inheritanceUsing: { ${p.name}: sharedTable }\`.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/repo-access-checks.ts
  // ----------------------------------------------------------------------
  "loom.repository-access-outside-workflow": (p: { where: unknown; repoName: unknown }) =>
    `${p.where} names repository '${p.repoName}', but a domain member body has no repository in scope — only a workflow (or a command/query handler, or a 'domainService' reading its own context) can load another aggregate. Every backend renders the unresolved name verbatim into a class that never binds it, so the generated project does not compile (node TS2304, .NET CS0103, Java "cannot find symbol", Python NameError, Phoenix an unbound variable). Move the read into a workflow — 'let x = ${p.repoName}.get(…)' — and pass the value on in the command it sends, whose 'commandHandler' calls this member with it.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/index-suggestion-checks.ts
  // ----------------------------------------------------------------------
  "loom.index-suggestion#search": (p: { name: unknown; fields: unknown; resource?: unknown }) =>
    `'${p.name}' is searched by word over ${p.fields} but has no index for it. ` +
    `Consider \`index: [${p.name}.search(${p.fields})]\` ` +
    `${p.resource ? `on resource '${p.resource}'` : "on its `kind: state` resource"}.`,
  "loom.index-suggestion": (p: { name: unknown; fName: unknown; resource?: unknown }) =>
    `'${p.name}.${p.fName}' is read on a query filter but has no index. ` +
    `Consider \`index: [${p.name}.${p.fName}]\` ` +
    `${p.resource ? `on resource '${p.resource}'` : "on its `kind: state` resource"}.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/query-checks.ts
  // ----------------------------------------------------------------------
  "loom.find-where-not-queryable": (p: { name: unknown; findName: unknown; offending: unknown }) =>
    `repository '${p.name}' find '${p.findName}': ` +
    `where-clause is not queryable (${p.offending}). ` +
    `Allowed: comparisons, and/or/not, parens, ` +
    `'this.<column>' / 'this.<vo>.<sub>' refs, parameter refs, literals.`,
  "loom.find-where-unknown-field": (p: {
    name: unknown;
    findName: unknown;
    unknown: unknown;
    aggName: unknown;
    suggestion?: unknown;
  }) =>
    `repository '${p.name}' find '${p.findName}': ` +
    `where-clause references unknown field ${p.unknown} on aggregate '${p.aggName}'.` +
    didYouMean(p.suggestion),
  // ----------------------------------------------------------------------
  // src/ir/validate/checks/exists-checks.ts
  // ----------------------------------------------------------------------
  "loom.exists-outside-query": (p: { aggregate: unknown; source: unknown }) =>
    `${p.source}: 'exists ${p.aggregate} as … where …' is admitted only where it can read the ` +
    "database: compiled into a query (a 'criterion' read through '<Aggregate>.all' / '<Aggregate>.find', a 'retrieval' 'where', a row 'filter', the 'where' of a policy rule) or as an application-layer gate (the header 'requires' of a create, public operation or destroy, or an operation 'when'). A 'precondition', a private operation, an operation of a part, a derived or a page is evaluated where no repository is in scope; move the test into one of those positions.",
  "loom.exists-outside-query#projection": (p: { aggregate: unknown; source: unknown }) =>
    `${p.source}: 'exists ${p.aggregate} as … where …' is not supported in a projection 'where' — ` +
    "a projection query has its own renderers, which have no EXISTS arm. Filter the source rows " +
    "with a criterion on a '<Aggregate>.all' read, or join the aggregate ('join … as … on …').",
  "loom.exists-create-gate-own-rows": (p: { aggregate: unknown }) =>
    `The gate \`!exists ${p.aggregate} …\` on this create sees only the '${p.aggregate}' rows the caller ` +
    "may read, and two creates at once both find none, so it does not keep the key free. Declare " +
    "`unique (…)` over the fields that must not repeat: the database then refuses the second row (409) " +
    "whoever holds the first. A row whose key has a null field never collides, so a key that is " +
    "free again after a while is `unique (key, open)` with `open: bool?` set to `null` at the end.",
  "loom.exists-cross-context": (p: { aggregate: unknown; context: unknown; source: unknown }) =>
    `${p.source}: 'exists ${p.aggregate}' quantifies over an aggregate that is not declared in ` +
    `context '${p.context}'. An EXISTS subquery reads the same database as the enclosing row, so ` +
    "the quantified aggregate must be declared in the same context, or in a context that every " +
    `deployable hosting '${p.context}' also hosts on the same storage (on a live target with ` +
    "relational persistence).",
  "loom.exists-unsupported#self": (p: { aggregate: unknown; source: unknown }) =>
    `${p.source}: 'exists ${p.aggregate}' quantifies over the aggregate of the row being ` +
    "filtered, which a query cannot do. Compare the row's own fields directly, quantify over a " +
    "different aggregate, or ask it by itself in a gate ('requires' / 'when') and not inside " +
    "another 'exists': there the read is a query of its own.",
  "loom.exists-unsupported#ref-membership": (p: {
    aggregate: unknown;
    source: unknown;
    dName: unknown;
    platform: unknown;
  }) =>
    `${p.source}: 'exists ${p.aggregate}' reaches a reference-collection membership ` +
    `('….contains(…)' over an 'X id[]' field), which deployable '${p.dName}' ` +
    `(platform: ${p.platform}) cannot spell inside a subquery. Model the collection as its own aggregate ` +
    "and quantify over that.",
  "loom.exists-unsupported#storage": (p: { aggregate: unknown; source: unknown; why: unknown }) =>
    `${p.source}: 'exists ${p.aggregate}' — ${p.why}. An EXISTS subquery reads a relational ` +
    "state table, so both the quantified aggregate and the row it filters must be stored as " +
    "plain relational state rows.",
  "loom.find-where-column-column": (p: { name: unknown; findName: unknown; bothCols: unknown }) =>
    `repository '${p.name}' find '${p.findName}': ` +
    `comparison between two columns (${p.bothCols}) is not queryable. ` +
    `Drizzle's eq()/ne()/lt()/etc. require one column and one value (parameter, literal, or enum value).`,
  "loom.criterion-not-selectable#not-selectable": (p: { name: unknown; offending: unknown }) =>
    `aggregate '${p.name}': a 'filter' capability predicate is not selectable (${p.offending}). ` +
    `Capability filters install at the query layer, so they must lower to the queryable subset: ` +
    `comparisons, and/or/not, parens, 'this.<column>' / 'this.<vo>.<sub>' refs, 'currentUser.<field>', literals.`,
  "loom.criterion-not-selectable#ref-membership": (p: {
    name: unknown;
    dName: unknown;
    platform: unknown;
  }) =>
    `aggregate '${p.name}': a row filter tests membership of a reference collection ` +
    `('….contains(…)' over an 'X id[]' field), which deployable '${p.dName}' ` +
    `(platform: ${p.platform}) cannot spell in a row filter. Read through a 'criterion' instead, ` +
    "model the collection as its own aggregate, or host the context on 'platform: node'.",
  "loom.criterion-not-selectable#unknown-field": (p: {
    name: unknown;
    unknown: unknown;
    suggestion?: unknown;
  }) =>
    `aggregate '${p.name}': a 'filter' capability predicate references unknown field ${p.unknown} on '${p.name}'.` +
    didYouMean(p.suggestion),
  "loom.retrieval-where-not-queryable": (p: { name: unknown; offending: unknown }) =>
    `retrieval '${p.name}': where-clause is not queryable (${p.offending}). ` +
    `Allowed: comparisons, and/or/not, parens, 'this.<column>' / 'this.<vo>.<sub>' refs, parameter refs, literals.`,
  "loom.retrieval-where-not-queryable#criterion": (p: { name: unknown; offending: unknown }) =>
    `criterion '${p.name}': a repository read runs its condition in the database, and the ` +
    `condition is not queryable (${p.offending}). Allowed: comparisons, and/or/not, parens, ` +
    `'this.<column>' / 'this.<vo>.<sub>' refs, parameter refs, literals.`,
  "loom.retrieval-where-unknown-field": (p: {
    name: unknown;
    unknown: unknown;
    aggName: unknown;
    suggestion?: unknown;
  }) =>
    `retrieval '${p.name}': where-clause references unknown field ${p.unknown} on aggregate '${p.aggName}'.` +
    didYouMean(p.suggestion),
  "loom.retrieval-where-column-column": (p: { name: unknown; bothCols: unknown }) =>
    `retrieval '${p.name}': comparison between two columns (${p.bothCols}) is not queryable. ` +
    `eq()/ne()/lt()/etc. require one column and one value (parameter, literal, or enum value).`,
  "loom.retrieval-sort-unknown-field": (p: {
    name: unknown;
    headName: unknown;
    aggName: unknown;
    suggestion?: unknown;
  }) =>
    `retrieval '${p.name}': sort references unknown field '${p.headName}' on aggregate '${p.aggName}'.` +
    didYouMean(p.suggestion),
  "loom.retrieval-sort-unknown-field#segment": (p: {
    name: unknown;
    path: unknown;
    segment: unknown;
    owner: unknown;
    suggestion?: unknown;
  }) =>
    `retrieval '${p.name}': sort path '${p.path}' names '${p.segment}', which is not a member of ${p.owner}.` +
    didYouMean(p.suggestion),
  "loom.retrieval-loads-unsupported": (p: { name: unknown }) =>
    `retrieval '${p.name}': explicit 'loads:' is not supported yet — ` +
    `retrievals load the whole aggregate. (Per-operation autoload is planned.)`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/ui-framework-checks.ts — the two LiveView
  // component-HOISTING collisions (§18 emitter sentinels).  Both used to be a
  // bare `throw new Error` in `liveview-emit.ts`, raised mid-generate on a
  // `.ddd` that had just validated `0 error(s), 0 warning(s)`.
  // ----------------------------------------------------------------------
  "loom.saving-shape-unsupported": (p: {
    name: unknown;
    platform: unknown;
    ctxName: unknown;
    aggName: unknown;
    shape: unknown;
    supported: unknown;
  }) =>
    `Deployable '${p.name}' (platform ${p.platform}) hosts aggregate ` +
    `'${p.ctxName}.${p.aggName}' with shape(${p.shape}), but that backend can only ` +
    `emit: ${p.supported}.  Use a supported shape, or host this ` +
    `aggregate on a deployable whose platform emits shape(${p.shape}).`,
  // (the old `loom.context-filter-unsupported`'s `#unsupported-predicate` slug
  //  lived here — the "this backend cannot emit that filter" refusal.  There is no such message:
  //  every backend family wires capability filters on every saving shape, and a
  //  message with no reachable call site is an orphan the catalogue gate
  //  rejects — one that documents a limitation the code does not have.  A
  //  future unwired (family, shape) pair adds its own, naming itself.)
  "loom.filter-bypass-unknown-capability": (p: {
    site: unknown;
    ctxName: unknown;
    aggName: unknown;
    cap: unknown;
  }) =>
    `${p.site} on aggregate '${p.ctxName}.${p.aggName}' ignores ` +
    `capability '${p.cap}', but that aggregate does not implement '${p.cap}'. Implement it ` +
    `(\`is ${p.cap}\`) or correct the capability name in the 'ignoring' clause.`,
  "loom.filter-bypass-no-filter": (p: {
    site: unknown;
    ctxName: unknown;
    aggName: unknown;
    cap: unknown;
  }) =>
    `${p.site} on aggregate '${p.ctxName}.${p.aggName}' ignores ` +
    `capability '${p.cap}', but '${p.cap}' contributes no query-filter to bypass (it is a ` +
    `stamps-only / fields-only capability). Remove '${p.cap}' from the 'ignoring' clause.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/tenancy-checks.ts
  // ----------------------------------------------------------------------
  "loom.unique-ignoring-invalid": (p: { source: unknown; name: unknown }) =>
    `\`${p.source}\` on '${p.name}': \`ignoring tenantOwned\` keeps a key unique across every ` +
    `tenant, so it belongs only on a \`tenantOwned\` aggregate, whose keys are otherwise unique ` +
    `inside each tenant. '${p.name}' is not tenant-owned: drop the clause.`,
  "loom.unique-ignoring-invalid#capability": (p: {
    source: unknown;
    name: unknown;
    capability: unknown;
  }) =>
    `\`${p.source}\` on '${p.name}': a unique key ignores only \`tenantOwned\` (the tenant ` +
    `scope of its index); '${p.capability}' scopes no key.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/workflow-checks.ts
  // ----------------------------------------------------------------------
  "loom.column-name-collision": (p: {
    owner: unknown;
    first: unknown;
    second: unknown;
    column: unknown;
    table: unknown;
  }) =>
    `${p.owner}: ${p.first} and ${p.second} are both stored in column '${p.column}' of ` +
    `'${p.table}' — a field that holds an id is stored as '<name>_id' (a trailing 'Id' in its ` +
    `name is dropped), any other as its name in snake case. Rename the field.`,
  "loom.column-name-collision#cut": (p: {
    owner: unknown;
    first: unknown;
    second: unknown;
    column: unknown;
    table: unknown;
  }) =>
    `${p.owner}: ${p.first} and ${p.second} are both stored in column '${p.column}' of ` +
    `'${p.table}' — Postgres keeps the first 63 bytes of a column's name, and the two differ ` +
    `only after them. Shorten a field.`,
  "loom.column-name-collision#subtypes": (
    p: Record<"root" | "field" | "first" | "firstType" | "second" | "secondType", unknown>,
  ) =>
    `'${p.field}' is '${p.firstType}' in '${p.first}' and '${p.secondType}' in '${p.second}', and both ` +
    `are stored in the shared table of '${p.root}', where one field name is one column. Rename one of the ` +
    `fields, or store the subtypes in tables of their own (\`inheritanceUsing: { ${p.root}: ownTable }\`).`,
  "loom.persisted-table-collision": (p: {
    ctx: unknown;
    first: unknown;
    second: unknown;
    table: unknown;
  }) =>
    `context '${p.ctx}': ${p.first} and ${p.second} both persist to table '${p.table}' — ` +
    `table names are derived from declared names (snake case, pluralised), so the migration ` +
    `would create '${p.table}' twice and every backend would bind two models to one relation. ` +
    `Rename one of them.`,
  "loom.persisted-table-collision#hosted": (p: {
    deployable: unknown;
    persistence: unknown;
    first: unknown;
    second: unknown;
    table: unknown;
  }) =>
    `deployable '${p.deployable}': ${p.first} and ${p.second} both persist to table ` +
    `'${p.table}'. Each context has its own schema, but 'persistence: ${p.persistence}' names ` +
    `tables without it, so one context would read and write the other's rows. Give one of them ` +
    `another plural in the 'language' dictionary, rename it, host the contexts on separate ` +
    `deployables, or use the platform's default persistence.`,
  "loom.persisted-table-reserved#declaration": (p: {
    ctx: unknown;
    owner: unknown;
    table: unknown;
  }) =>
    `context '${p.ctx}': ${p.owner} persists to table '${p.table}', and table names starting ` +
    `with '_' are reserved for the tables the generated runtime owns (outbox, inbox, timers, ` +
    `migration and seed ledgers). Rename the declaration so its name does not start with '_'.`,
  "loom.repo-unknown-read": (p: { repoName: unknown; method: unknown; suggestion?: unknown }) =>
    `repository '${p.repoName}' has no method '${p.method}'.${didYouMean(p.suggestion)}  A repository declares no reads of its own: read with get / find(id), getBy / findBy over a declared \`unique (…)\` key, or find / all over a criterion or retrieval.`,
  "loom.repo-unknown-call": (p: {
    receiver: unknown;
    member: unknown;
    agg: unknown;
    offers: unknown;
    instead: unknown;
  }) =>
    `'${p.receiver}.${p.member}(…)' names nothing: aggregate '${p.agg}' has no '${p.member}' to call by name.${p.instead}  On '${p.agg}' you can ${p.offers}.`,
  "loom.repo-unknown-call#unit-test": (p: {
    receiver: unknown;
    member: unknown;
    agg: unknown;
    ctx: unknown;
  }) =>
    `'${p.receiver}.${p.member}(…)' needs a repository, and a unit test has none. Build the value with '${p.agg}.create(…)', or move the test into a context test: a \`test\` declared in context '${p.ctx}'.`,
  "loom.repo-unknown-call#foreign": (p: {
    receiver: unknown;
    member: unknown;
    owner: unknown;
    ctx: unknown;
  }) =>
    `'${p.receiver}.${p.member}(…)' names nothing: '${p.receiver}' is an aggregate of context '${p.owner}', and a body in '${p.ctx}' reaches only its own context's aggregates. Take the value as a parameter, or move this into '${p.owner}'.`,
  "loom.history-read-unpaged": (p: { handler: unknown }) =>
    `queryHandler '${p.handler}' answers a whole audit trail (\`AuditEntry[]\`), which grows with every command on the row. Declare it \`: AuditEntry paged\`: the body stays as it is, and its route answers \`{ items, page, pageSize, total, totalPages }\`.`,
  "loom.history-read-placement": (p: { where: unknown }) =>
    `${p.where} reads a history with '<Aggregate>.history(id)', but a history read binds only with \`let\` in a queryHandler body. ` +
    `Move it into a queryHandler: \`let h = Order.history(id)\` then \`return h\`.`,
  "loom.history-not-audited": (p: { handler: unknown; repoName: unknown; aggName: unknown }) =>
    `queryHandler '${p.handler}' reads '${p.repoName}.history(…)', but '${p.aggName}' keeps no history: ` +
    `the aggregate must be \`is changeAudited\`, with a response record with at least one field that is not stamped or secret.`,
  "loom.findall-criterion-mismatch": (p: {
    owner: unknown;
    critName: unknown;
    candidate: unknown;
    repoName: unknown;
    aggName: unknown;
  }) =>
    `${p.owner}: criterion '${p.critName}' is over '${p.candidate}', but the criterion query on '${p.repoName}' queries '${p.aggName}'.  It needs a criterion 'of ${p.aggName}'.`,
  "loom.findall-criterion-arity": (p: {
    owner: unknown;
    critName: unknown;
    length: unknown;
    repoName: unknown;
    retrievalArgsLength: unknown;
  }) =>
    `${p.owner}: criterion '${p.critName}' takes ${p.length} argument(s), but the criterion query on '${p.repoName}' passed ${p.retrievalArgsLength}.`,
  "loom.findall-no-page": (p: { owner: unknown; critName: unknown; repoName: unknown }) =>
    `${p.owner}: criterion query '${p.critName}' on '${p.repoName}' answers every matching row, however many there are.  Bound the answer with 'page: { offset: 0, limit: N }'.`,
  "loom.repo-all-arg#integration-test": (p: { receiver: unknown }) =>
    `'${p.receiver}.all(…)' in a context 'test' reads the whole collection through the ` +
    `generated repository, which takes no criterion, retrieval, 'sort:' or 'page:' there. ` +
    `Write '${p.receiver}.all()' and assert over the list, or exercise the filtered read ` +
    `through the query handler that runs it.`,
  "loom.repository-unknown": (p: {
    receiver: unknown;
    verb: unknown;
    ctx: unknown;
    agg: unknown;
    declared: unknown;
  }) =>
    `'${p.receiver}.${p.verb}(…)' reads an aggregate, but no aggregate named '${p.receiver}' is ` +
    `declared in context '${p.ctx}'.${p.declared}  Read an aggregate by its own name — ` +
    `\`${p.agg}.${p.verb}(…)\`.`,
  "loom.repository-base-read": (p: { where: unknown; base: unknown; segment: unknown }) =>
    `'${p.where}' reads the abstract aggregate '${p.base}'.  An abstract base is read only by a ` +
    `queryHandler whose whole body is \`let r = ${p.base}.all()  return r\`, routed, if at all, ` +
    `at \`GET /${p.segment}\`, or \`let r = ${p.base}.get(<id>)  return r\`, routed, if at all, ` +
    `at \`GET /${p.segment}/{id}\`.  Filters, further statements, other routes and other bodies ` +
    `are not served: read a subtype there.`,
  "loom.repository-unknown#builtin": (p: { receiver: unknown; member: unknown; agg: unknown }) =>
    `'${p.receiver}.${p.member}(…)': the built-in '${p.agg}' is read by its own name.  Write ` +
    `\`${p.agg}.${p.member}(…)\`.`,
  "loom.repository-unknown#aggregate": (p: { receiver: unknown; verb: unknown }) =>
    `'${p.receiver}.${p.verb}(…)' cannot read '${p.receiver}': it has no rows of its own to ` +
    `read (an abstract aggregate is read through its subtypes).`,
} satisfies Record<string, MessageEntry>;
