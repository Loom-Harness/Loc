// The `projection` family of the diagnostic-message catalog: projections, query handlers and paged reads.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.  A code with a brand-new first segment adds
// that segment to the family it belongs with.

import { didYouMean, type MessageEntry, misfitBranch } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["projection", "query", "read", "paged", "instance"] as const;

export const messages = {
  "loom.projection-row-ruled-source": (p: { name: unknown; event: unknown }) =>
    `folded projection '${p.name}' folds '${p.event}', whose source has a row rule: the projection's rows carry no rule, so a user the source excludes would read them. Use a query-time projection (\`from … select\`), which reads under the source's rules.`,
  "loom.query-answer-misuse#member": (p: { name: unknown; member: unknown }) =>
    `a sent query answers '${p.name}Response', a record without '${p.member}': it carries the fields the ` +
    `response declares, and none of the functions of '${p.name}'. Read a field it carries, or use ` +
    `'${p.member}' in the query's handler and answer the result.`,
  "loom.query-answer-misuse#argument": (p: { name: unknown; callee: unknown }) =>
    `'${p.callee}' takes a '${p.name}', and a sent query answers '${p.name}Response', a record with neither its ` +
    `functions nor its hidden fields. Call '${p.callee}' in the query's handler and answer its result.`,
  "loom.query-send-cycle#context": (p: { path: unknown }) =>
    `query sends form a cycle between contexts: ${p.path}.  A query send must end: break the cycle, so the contexts read one way.`,
  "loom.query-send-cycle#handler": (p: { path: unknown }) =>
    `query sends form a cycle between handlers: ${p.path}.  Such a send never returns: break the cycle.`,
  // src/ir/validate/checks/migration-checks.ts
  "loom.projection-fill-invalid": (p: { name: unknown; why: unknown }) =>
    `initial fill of projection '${p.name}': ${p.why}.`,
  // A workflow's instance rows, read like a projection's.
  "loom.instance-read-placement": (p: { where: unknown }) =>
    `${p.where} reads a workflow's instances with '<Workflow>.instances()' / '<Workflow>.instance(key)', but an instance read binds only with \`let\` in a queryHandler body. ` +
    `Move it into a queryHandler: \`let xs = Fulfillment.instances()\` then \`return xs\`.`,
  "loom.instance-read-unobservable": (p: { handler: unknown; workflow: unknown }) =>
    `queryHandler '${p.handler}' reads the instances of workflow '${p.workflow}', but it keeps no instance rows to read: ` +
    `a workflow keeps instance rows only when it has a correlation field (\`create(…) by <field>\`).`,
  "loom.instance-effect-needs-route-id": (p: { name: unknown; route: unknown }) =>
    `page '${p.name}': \`match await …\` awaits an aggregate instance operation, which acts ` +
    `on the record identified by the page's route \`:id\` — but this page (route ` +
    `"${p.route}") declares no \`:id\` param, so no record is in scope.  Host the ` +
    `effect on a detail page (\`route: "/…/:id"\`), or drive the op through a form primitive ` +
    `(OperationForm).`,
  // ----------------------------------------------------------------------
  // src/ir/validate/checks/history-read-checks.ts — a projection read in a body
  // ----------------------------------------------------------------------
  "loom.projection-read-placement": (p: { where: unknown }) =>
    `${p.where} reads a projection's rows with '<Projection>.all()' / '<Projection>.get(key)', but a projection read binds only with \`let\` in a queryHandler body. ` +
    `Move it into a queryHandler: \`let xs = OrderBoard.all()\` then \`return xs\`.`,
  "loom.projection-immutable-field": (p: { projection: unknown; field: unknown }) =>
    `'immutable' has no meaning on '${p.projection}.${p.field}': a projection has no 'create', so no moment sets a field once. ` +
    `Remove 'immutable'.`,
  "loom.projection-param-type": (p: { projection: unknown; param: unknown }) =>
    `Projection '${p.projection}' takes '${p.param}', which a query string cannot carry. A parameter is a scalar, an id, an enum or a list of them: pass the fields it needs one by one.`,
  "loom.projection-read-shape": (p: { handler: unknown; projection: unknown; reason: unknown }) =>
    `queryHandler '${p.handler}' reads projection '${p.projection}', but the read does not fit it: ${p.reason}.`,
  // ----------------------------------------------------------------------
  // src/ir/validate/checks/structural-checks.ts
  // ----------------------------------------------------------------------
  "loom.paged-param-reserved#find": (p: {
    name: unknown;
    findName: unknown;
    param: unknown;
    key: unknown;
    reserved: unknown;
  }) =>
    `repository '${p.name}' paged find '${p.findName}': parameter '${p.param}' collides with the ` +
    `paging query parameter '${p.key}' every paged read adds (${p.reserved}) — the request would carry ` +
    `two values for one query key, and every generated repository / controller signature a duplicate ` +
    `parameter.  Rename the parameter (e.g. '${p.param}Filter').`,
  "loom.paged-param-reserved#query-record": (p: {
    name: unknown;
    record: unknown;
    field: unknown;
    key: unknown;
    reserved: unknown;
  }) =>
    `queryHandler '${p.name}' returns a \`paged\` result, and field '${p.field}' of its query record '${p.record}' ` +
    `collides with the paging query parameter '${p.key}' every paged read adds (${p.reserved}) — the request ` +
    `would carry two values for one query key.  Write it as '${p.key}' to declare the paging parameter itself, ` +
    `or rename the field (e.g. '${p.field}Filter').`,
  "loom.paged-param-reserved#wire-word": (p: Record<string, unknown>) =>
    `queryHandler '${p.name}' returns a \`paged\` result, and '${p.field}' is only the query key of the paging ` +
    `parameter a model names '${p.control}'.  Write '${p.control}: string'; the request still carries '${p.field}'.`,
  "loom.paged-param-reserved#no-sort": (p: { name: unknown; record: unknown; field: unknown }) =>
    `queryHandler '${p.name}' answers rows in the order of the read itself, so field '${p.field}' of its query ` +
    `record '${p.record}' would sort nothing.  Declare 'page' and 'pageSize' only.`,
  "loom.paged-param-reserved#control-type": (p: Record<string, unknown>) =>
    `field '${p.field}' of query record '${p.record}' is the paging parameter of queryHandler '${p.name}'.  ` +
    `Declare it '${p.field}: ${p.type}' (or '${p.type}?'), with no default: a request that leaves it off ` +
    `gets the first page at the standard size.`,
  "loom.paged-param-reserved#control-read": (p: Record<string, unknown>) =>
    `queryHandler '${p.name}' reads '${p.param}.${p.field}', but the paged read takes the paging parameters of ` +
    `its query record by itself.  Drop the read: \`let r = Order.all(<Criterion>(…))\` answers the requested page.`,
  "loom.paged-param-reserved#criterion": (p: {
    name: unknown;
    findName: unknown;
    param: unknown;
    key: unknown;
    reserved: unknown;
  }) =>
    `criterion '${p.name}' parameter '${p.param}' becomes a parameter of the paged read ` +
    `'${p.findName}' a paged queryHandler runs it through, where it collides with the paging query ` +
    `parameter '${p.key}' (${p.reserved}) — a duplicate parameter in every generated repository ` +
    `signature.  Rename the criterion parameter (e.g. '${p.param}Filter').`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/api-checks.ts
  // ----------------------------------------------------------------------
  "loom.query-handler-saves": (p: { name: unknown; qName: unknown }) =>
    `context '${p.name}': queryHandler '${p.qName}' mutates state (a save, op-call, emit, ` +
    `create, or assignment). A queryHandler must be read-only — use a commandHandler or a ` +
    `workflow for anything that writes.`,
  "loom.read-context-repo-write": (p: {
    name: unknown;
    label: unknown;
    method: unknown;
    context: unknown;
    handler: unknown;
  }) =>
    `api '${p.name}': route '${p.label}' is a read (${p.method}) but targets ` +
    `commandHandler '${p.context}.${p.handler}', which writes. A read ` +
    `position (an api read route, a queryHandler, or a 'reading' service) may not reach the ` +
    `mutating repository face — bind the read to a queryHandler.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/projection-checks.ts
  // ----------------------------------------------------------------------
  "loom.projection-workflow-source-not-observable": (p: { name: unknown; wfName: unknown }) =>
    `projection '${p.name}': workflow '${p.wfName}' has no observable instance state ` +
    "(it needs a single id-shaped correlation/state field), so it can't be a projection source.",
  "loom.projection-workflow-source-eventsourced-invalid": (p: { name: unknown; wfName: unknown }) =>
    `projection '${p.name}': workflow '${p.wfName}' is event-sourced, whose instances are a ` +
    "per-request fold of its event stream (no state table). A projection over an event-sourced " +
    "workflow source is not emitted yet — source it from a state-backed (non-event-sourced) " +
    "workflow, or fold the events into a keyed 'projection' instead.",
  "loom.projection-workflow-source-join-invalid": (p: { name: unknown }) =>
    `projection '${p.name}': a 'join' follow over a workflow source is not supported ` +
    "(by-id joins resolve an aggregate's identity, not a workflow instance). Read the " +
    "workflow's instance fields directly in 'select', or source the projection from an aggregate.",
  "loom.projection-workflow-source-ignoring-no-effect": (p: { name: unknown }) =>
    `projection '${p.name}': an 'ignoring' capability-filter bypass over a workflow source ` +
    "has no effect — a workflow instance read carries no capability query-filters. Remove the " +
    "'ignoring' clause.",
  "loom.projection-source-self": (p: { name: unknown }) =>
    `projection '${p.name}': a projection cannot source itself ('from ${p.name}').`,
  "loom.projection-source-not-materialized": (p: { name: unknown; srcName: unknown }) =>
    `projection '${p.name}': source projection '${p.srcName}' is query-time (a live read with ` +
    "no persisted read-model table), so there is nothing to read `from`. Source it from a folded " +
    "('on(e) { … }') projection, or from the underlying aggregate directly.",
  "loom.projection-source-join-invalid": (p: { name: unknown }) =>
    `projection '${p.name}': a 'join' follow over a projection source is not supported ` +
    "(by-id joins resolve an aggregate's identity, not a read-model row). Read the source row's " +
    "fields directly in 'select', or source the projection from an aggregate.",
  "loom.projection-source-ignoring-no-effect": (p: { name: unknown }) =>
    `projection '${p.name}': an 'ignoring' capability-filter bypass over a projection source ` +
    "has no effect — a read-model row read carries no capability query-filters. Remove the " +
    "'ignoring' clause.",
  "loom.projection-query-and-fold-invalid": (p: { name: unknown; clauses: unknown }) =>
    `projection '${p.name}' declares ${p.clauses} beside 'on(e)' event folds. A folded ` +
    `projection stores its row and serves it as stored — use EITHER a query-time projection ` +
    `('from … select …') OR a folded one ('on(e) { … }'), not both. A second projection ` +
    `'from ${p.name}' may filter the stored rows and compute from them, though not join.`,
  "loom.projection-shorthand-nonaggregate": (p: {
    name: unknown;
    source: unknown;
    sourceKind: unknown;
  }) =>
    `projection '${p.name}': the shorthand (select-less) form is supported for an ` +
    `AGGREGATE source only; source '${p.source}' is a ${p.sourceKind}. Add an explicit ` +
    `'select' (its rows are already served directly by the ${p.sourceKind}'s own read).`,
  "loom.projection-fields-without-select": (p: { name: unknown; source: unknown }) =>
    `projection '${p.name}' declares row fields but no 'select' to fill them, so every ` +
    `row would be empty. Add a 'select <field> = <expr>, …', or drop the fields for the ` +
    `shorthand form (the row then mirrors the '${p.source}' source's wire shape).`,
  "loom.projection-mask-invalid#query": (p: { name: unknown; field: unknown }) =>
    `projection '${p.name}' field '${p.field}' declares \`mask unless\` on a query-time projection, whose read does not apply a field mask. Gate the projection with \`requires\`, or mask the source aggregate's field and leave it out of this projection.`,
  "loom.projection-mask-invalid#key": (p: { name: unknown; field: unknown }) =>
    `projection '${p.name}' declares \`mask unless\` on its key '${p.field}' — the key is ` +
    `how a row is addressed, so it cannot be hidden from a caller who reads the row. Mask ` +
    `another column, or gate the projection with \`requires\`.`,
  "loom.projection-groupby-missing": (p: {
    name: unknown;
    aggregating: unknown;
    perRow: unknown;
    perRow2: unknown;
  }) =>
    `projection '${p.name}' mixes aggregation (${p.aggregating}) with per-row select(s) (${p.perRow}). That is a GROUP BY — one row per distinct ${p.perRow2} — so declare the grouping: add a 'group by' naming the source column each of them selects ('group by t.name' for 'nm = t.name') before the 'select'. Or aggregate ALL fields (a single-row total), or select all of them per-row.`,
  "loom.projection-aggregate-arg-not-columnar": (p: {
    name: unknown;
    field: unknown;
    op: unknown;
    source: unknown;
  }) =>
    `projection '${p.name}': 'select ${p.field} = ${p.op}(…)' aggregates a ` +
    `computed expression. An aggregation argument must be a plain column of the ` +
    `'${p.source}' source, written '<alias>.<field>' (e.g. '${p.op}(o.total)') — ` +
    `SQL aggregates a column, not a per-row computation.`,
  "loom.projection-aggregate-not-numeric": (p: Record<"name" | "field" | "op" | "type", unknown>) =>
    `projection '${p.name}': 'select ${p.field} = ${p.op}(…)' reads a '${p.type}' column, whose ` +
    `values are not numbers, so they have no sum and no average. Aggregate an 'int', 'long', ` +
    `'decimal' or 'money' column. To learn how many rows have a given value, 'count()' the rows a ` +
    `'where' keeps.`,
  "loom.projection-aggregate-unordered": (p: Record<"name" | "field" | "op" | "type", unknown>) =>
    `projection '${p.name}': 'select ${p.field} = ${p.op}(…)' reads a '${p.type}' column, whose ` +
    `values have no order, so none of them is the smallest or the largest. Aggregate a number, a ` +
    `text, an enum, a date or a datetime. To learn whether any row has a given value, 'count()' ` +
    `the rows a 'where' keeps.`,
  "loom.projection-aggregate-type-mismatch": (p: {
    name: unknown;
    field: unknown;
    op: unknown;
    declared: unknown;
    result: unknown;
    hint: unknown;
  }) =>
    `projection '${p.name}': field '${p.field}' is declared '${p.declared}' but ` +
    `'${p.op}(…)' produces '${p.result}'. The DECLARED type is what the response ` +
    `schema and every backend's numeric coercion are built from, so the mismatch ` +
    `would silently re-code the value. Declare '${p.field}: ${p.result}'${p.hint}.`,
  "loom.projection-select-reads": (p: { name: unknown; field: unknown; call: unknown }) =>
    `projection '${p.name}': 'select ${p.field} = …' calls domain service '${p.call}(…)', which ` +
    `reads a repository. 'join' the aggregate it reads and select its field instead.`,
  "loom.projection-select-duration": (p: { name: unknown; field: unknown }) =>
    `projection '${p.name}' select '${p.field}' is a 'duration' (a 'datetime - datetime' ` +
    `span), and a duration is expression-only: it has no column and no wire form on any ` +
    `backend.  Select the two datetimes instead and compute the span where it is read.`,
  "loom.projection-select-optional": (p: { name: unknown; field: unknown; type: unknown }) =>
    `projection '${p.name}': 'select ${p.field} = …' can be absent, but the row declares ` +
    `'${p.field}: ${p.type}' required, so a source row without a value has no answer. Give it a ` +
    `fallback ('select ${p.field} = … ?? <value>'), or declare '${p.field}: ${p.type}?'.`,
  "loom.projection-select-optional#group-key": (p: {
    name: unknown;
    field: unknown;
    type: unknown;
  }) =>
    `projection '${p.name}': 'select ${p.field} = …' is a grouping key that can be absent, but the ` +
    `row declares '${p.field}: ${p.type}' required, so the group of rows without a value has no ` +
    `answer. Declare '${p.field}: ${p.type}?'.`,
  "loom.projection-select-optional#aggregate": (p: {
    name: unknown;
    field: unknown;
    op: unknown;
    type: unknown;
    over: unknown;
  }) =>
    `projection '${p.name}': 'select ${p.field} = ${p.op}(…)' has no value over ${p.over}, and ` +
    `'${p.type}' has no zero to answer instead. Declare '${p.field}: ${p.type}?' in the row.`,
  "loom.projection-select-optional#masked": (p: {
    reader: unknown;
    name: unknown;
    field: unknown;
    type: unknown;
  }) =>
    `'${p.reader}' reads '${p.field}' of projection '${p.name}', which is null to a ` +
    `caller the \`mask unless\` on its source refuses, but the row declares '${p.field}: ${p.type}' ` +
    `required. Declare '${p.field}: ${p.type}?'.`,
  "loom.projection-aggregate-arity#count": (p: { name: unknown; field: unknown }) =>
    `projection '${p.name}': 'select ${p.field} = count(…)' passes a column to 'count', which ` +
    `takes none — 'count()' counts the rows (per group under 'group by'), never the values of ` +
    `a column. To count only the rows where a condition holds, narrow them with the ` +
    `projection's 'where' (in a projection of its own), or keep an int 0/1 column and 'sum' it.`,
  "loom.projection-aggregate-arity#column": (p: {
    name: unknown;
    field: unknown;
    op: unknown;
    argCount: unknown;
  }) =>
    `projection '${p.name}': 'select ${p.field} = ${p.op}(…)' passes ${p.argCount} argument(s), ` +
    `but '${p.op}' aggregates exactly one source column — write '${p.op}(<alias>.<field>)'.`,
  "loom.projection-select-unknown-field": (p: {
    name: unknown;
    field: unknown;
    declared: unknown;
  }) =>
    `projection '${p.name}': 'select ${p.field} = …' fills no declared field, so the value is ` +
    `never read and the declared row is left unfilled. Declared fields: ${p.declared}.`,
  "loom.projection-select-unresolved": (p: {
    name: unknown;
    field: unknown;
    unresolved: unknown;
    source: unknown;
    hint: unknown;
  }) =>
    `projection '${p.name}': 'select ${p.field} = …' references '${p.unresolved}', which ` +
    `resolves to nothing — not a field of the '${p.source}' source, not a 'join' alias, ` +
    `not a parameter${p.hint}. It would be emitted as an undeclared identifier.`,
  "loom.projection-where-not-queryable": (p: { name: unknown; offending: unknown }) =>
    `projection '${p.name}': where-clause is not queryable (${p.offending}). ` +
    `Allowed: comparisons, and/or/not, parens, '<alias>.<column>' / '<alias>.<vo>.<sub>' refs, ` +
    `parameter refs, literals — the 'where' is pushed down to SQL, so it carries the same ` +
    `subset a repository 'find … where' does.`,
  "loom.projection-groupby-source-invalid": (p: { name: unknown; why: unknown }) =>
    `projection '${p.name}' declares 'group by', but ${p.why}. A grouped ` +
    `projection reads (and groups) an AGGREGATE source's table in SQL — ` +
    `add 'from <Aggregate>'.`,
  "loom.projection-groupby-keyed-invalid": (p: { name: unknown; correlationField: unknown }) =>
    `projection '${p.name}' declares both 'key: ${p.correlationField}' and ` +
    `'group by'. A grouped projection's rows ARE the groups (one per distinct ` +
    `key combination), not id-keyed entities — drop the 'key:'.`,
  "loom.projection-join-key-mismatch": (p: {
    name: unknown;
    aggregate: unknown;
    alias: unknown;
    type: unknown;
  }) =>
    `projection '${p.name}': 'join ${p.aggregate} as ${p.alias}' loads each ${p.aggregate} by its id, ` +
    `but the 'on' key is a '${p.type}'. Join on a field declared '${p.aggregate} id'.`,
  "loom.projection-join-key-mismatch#shape": (p: {
    name: unknown;
    aggregate: unknown;
    alias: unknown;
  }) =>
    `projection '${p.name}': 'join ${p.aggregate} as ${p.alias}' loads each ${p.aggregate} by its id, ` +
    `but the 'on' key is a computed value. Join on a field declared '${p.aggregate} id'.`,
  "loom.projection-groupby-join-invalid": (p: { name: unknown }) =>
    `projection '${p.name}': 'join' and 'group by' don't compose — a join is a ` +
    `by-id bulk load AFTER the query, so its columns can't participate in the SQL ` +
    `GROUP BY. Group by source columns only, or drop the 'group by'.`,
  "loom.projection-groupby-join-invalid#whole-table": (p: { name: unknown }) =>
    `projection '${p.name}': a 'join' and an aggregation over the whole source don't compose — ` +
    `a join is a by-id bulk load AFTER the query, so its columns can't be aggregated in SQL. ` +
    `Aggregate the source's own columns, or make the joined aggregate the 'from' source.`,
  "loom.projection-groupby-no-aggregate": (p: { name: unknown }) =>
    `projection '${p.name}' declares 'group by' but no aggregate 'select' ` +
    `(count/sum/avg/min/max) to compute per group — that is just DISTINCT. Add an ` +
    `aggregate select (e.g. 'orders = count()'), or drop the 'group by' for the ` +
    `per-row read.`,
  "loom.projection-groupby-key-not-columnar": (p: { name: unknown; source: unknown }) =>
    `projection '${p.name}': a 'group by' column must be a plain field of the ` +
    `'${p.source}' source (e.g. '<alias>.<field>'), optionally bucketed by a ` +
    `supported grouping transform ('<alias>.<datetime field>.startOfDay()'), so it ` +
    `can be grouped in SQL — other computed grouping keys are not supported yet.`,
  "loom.projection-groupby-select-not-grouped": (p: { name: unknown; field: unknown }) =>
    `projection '${p.name}': 'select ${p.field} = …' is per-row but not one of the ` +
    `'group by' columns, so it has no single value per group. Select a grouping ` +
    `column directly, aggregate it (sum/min/max/…), or add it to the 'group by'.`,
  // The direct-table arms (`select … = count()/sum(…)`, `group by`) push the
  // aggregation into SQL, so they name COLUMNS on the source aggregate's own
  // table.  A source that has no such columns — an event-sourced stream, a
  // `shape: document` jsonb blob, a TPC abstract base with no table of its own
  // — produced code that did not compile on EVERY backend, silently.  Not an
  // adapter boundary: the way out is the shape of the read, not the deployable.
  "loom.projection-money-sum-mixed-currency": (p: { name: unknown; field: unknown; op: unknown }) =>
    `Query-time projection '${p.name}': '${p.field}' takes ${p.op} over a Money amount without grouping by that column's currency, so rows in different currencies are added together.  Store the currency as a field of its own next to a plain 'money' amount, then 'group by' that field and select it, to get one row per currency.`,
  "loom.projection-columnless-source": (p: { name: unknown; ctxName: unknown; reason: unknown }) =>
    `Query-time projection '${p.ctxName}.${p.name}' ${p.reason}. The aggregating read is ` +
    `computed IN SQL — that is the point of the shape — so it can only name real columns. ` +
    `Drop the aggregation for the per-row read (which hydrates each row through the ` +
    `aggregate's repository), fold the number into a materialized projection ('on(e: …)'), ` +
    `or source the aggregation from a relationally-stored aggregate.`,
  // A direct-table aggregation over a `shape: document` source whose capability
  // filters (tenancy scope, soft-delete, any `filter` capability) would have to
  // be applied.  Those predicates name COLUMNS — `tenant_id`, `is_deleted` — and
  // a document table is `(id, data, version)`, so four backends emit a reference
  // that does not exist and the fifth, EF Core, emits NO PREDICATE AT ALL: a
  // document aggregate gets no `HasQueryFilter` (its filters run in-app inside
  // `_CapabilityVisible`), so the aggregation compiles clean and counts every
  // tenant's rows.  A silent cross-tenant read is why this is refused rather
  // than left to the per-backend compile.
  "loom.projection-document-source-capability-filtered": (p: {
    name: unknown;
    ctxName: unknown;
    source: unknown;
    caps: unknown;
  }) =>
    `Query-time projection '${p.ctxName}.${p.name}' aggregates IN SQL over 'shape: document' ` +
    `aggregate '${p.source}', which is read-filtered by ${p.caps}. A document table is ` +
    `'(id, data, version)', so those filter predicates have no column to name: four backends ` +
    `emit a reference that does not exist, and EF Core silently emits no filter at all — the ` +
    `aggregate would count rows every other read of '${p.source}' excludes. Drop the ` +
    `aggregation for the per-row read (the repository applies the filters when it hydrates ` +
    `each row), fold the number into a materialized projection ('on(e: …)'), store ` +
    `'${p.source}' relationally, or waive the filters explicitly with 'ignoring'.`,
  "loom.projection-key-unknown": (p: {
    name: unknown;
    correlationField: unknown;
    suggestion?: unknown;
  }) =>
    `projection '${p.name}' is keyed by '${p.correlationField}', ` +
    `which is not a declared state field.${didYouMean(p.suggestion)}  Declare it as an id-shaped field, ` +
    `e.g. '${p.correlationField}: <Aggregate> id'.`,
  "loom.projection-key-not-id": (p: { name: unknown; correlationField: unknown }) =>
    `projection '${p.name}' is keyed by '${p.correlationField}', ` +
    `which is not id-shaped.  A projection's routing key must be an 'id' field ` +
    `(the row's primary key), e.g. '${p.correlationField}: <Aggregate> id'.`,
  "loom.projection-select-type": (p: {
    projection: unknown;
    field: unknown;
    declared: unknown;
    actual: unknown;
    branch?: unknown;
  }) =>
    `projection '${p.projection}' declares '${p.field}: ${p.declared}', but its select answers '${p.actual}'.${misfitBranch(p.branch)}`,
  "loom.projection-duplicate-on": (p: { name: unknown; param: unknown; event: unknown }) =>
    `projection '${p.name}' declares more than one 'on(${p.param}: ${p.event})' handler. ` +
    `Fold each event type in a single handler.`,
  "loom.projection-event-unkeyed#no-key-field": (p: {
    name: unknown;
    event: unknown;
    correlationField: unknown;
    param: unknown;
  }) =>
    `projection '${p.name}' folds '${p.event}', but that event has no ` +
    `'${p.correlationField}' field to route by.  Add the field to the event, ` +
    `or supply an explicit 'by <expr>' that extracts the key from '${p.param}'.`,
  // The SINGLETON case — the projection declares no `key:` at all, so
  // `correlationField` is absent.  The variant above used to be rendered here
  // too, interpolating the missing field as the literal text `undefined`
  // ("has no 'undefined' field to route by") and asking for a field no one can
  // name (audit finding F30).  A keyless fold has no key by construction; the
  // fix is the `key:` setting, not a field on the event.
  "loom.projection-event-unkeyed#singleton": (p: { name: unknown; event: unknown }) =>
    `projection '${p.name}' folds '${p.event}' but declares no 'key:' — a fold ` +
    `writes one row per key, and there is no key to route to.  Add 'key: ` +
    `<id field>', or drop the 'on(...)' handlers and make it a query-time ` +
    `projection (a 'from'/'where'/'select' comprehension), which is what a keyless ` +
    `projection means.`,
  "loom.projection-accumulate-optional": (p: {
    name: unknown;
    param: unknown;
    event: unknown;
    field: unknown;
    op: unknown;
  }) =>
    `projection '${p.name}' fold 'on(${p.param}: ${p.event})' applies '${p.op}' to ` +
    `'${p.field}', which is optional and declares no default.  A new row's ` +
    `optional field starts absent, and an absent value has no sum.  Make ` +
    `'${p.field}' required (it then starts at its type's zero), or give it a ` +
    `default.`,
  "loom.projection-shared-field#both": (p: { name: unknown; field: unknown }) =>
    `projection '${p.name}' field '${p.field}' is written by a tenant event and by a shared one, which ` +
    `is stored once for every tenant.  Give each its own field, and combine them where you read the row.`,
  "loom.projection-shared-field#read": (p: {
    name: unknown;
    event: unknown;
    field: unknown;
    writer: unknown;
  }) =>
    `projection '${p.name}' reads '${p.field}' in its fold of '${p.event}', and only ${p.writer} events write ` +
    `it; '${p.event}' is not one, and the two are stored apart.  Combine them where you read the row.`,
  "loom.projection-shared-field#start": (p: { name: unknown; field: unknown }) =>
    `projection '${p.name}' field '${p.field}' is filled by shared events, so its default must be a constant: \`now()\` or a caller's claim would answer differently at each read.`,
  "loom.projection-field-no-start": (p: { name: unknown; field: unknown; type: unknown }) =>
    `projection '${p.name}' field '${p.field}' is required, but a new row has no value to start it at: ` +
    `'${p.type}' has no zero and the field declares no default.  A fold creates the row on the first event for a key, ` +
    `before any statement writes '${p.field}'.  Give it a default ('${p.field}: ${p.type} = …'), or make it optional ('${p.field}: ${p.type}?') so it starts absent.`,
  "loom.projection-field-no-start#caller": (p: { name: unknown; field: unknown }) =>
    `projection '${p.name}' field '${p.field}' has a default that reads the caller, and an event has none. Carry the value on the event and assign it in the 'on(…)'.`,
  "loom.projection-key-assign": (p: {
    name: unknown;
    param: unknown;
    event: unknown;
    key: unknown;
  }) =>
    `projection '${p.name}' fold 'on(${p.param}: ${p.event})' assigns its key field ` +
    `'${p.key}'.  The key is immutable: the row is created with the key the fold ` +
    `routes by (\`e.${p.key}\`, or the handler's \`by <expr>\`), so the assignment is ` +
    `redundant at best and would move the row at worst.  Remove it; route by ` +
    `\`by <expr>\` if the event names the key differently.`,
  "loom.projection-fold-impure": (p: {
    name: unknown;
    param: unknown;
    event: unknown;
    impurity: unknown;
  }) =>
    `projection '${p.name}' fold 'on(${p.param}: ${p.event})' ${p.impurity}. A projection fold must be a pure, replayable function of the event — assignments and 'let' only.  To read a repository or emit, use a workflow that starts on or reacts to the event ('create(e: Event) by …' / 'on(e: Event)') instead.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/projection-read-gate-checks.ts
  // ----------------------------------------------------------------------
  "loom.projection-skips-read-gate": (p: { name: unknown; aggregate: unknown; gate: unknown }) =>
    `projection '${p.name}' reads aggregate '${p.aggregate}', which \`policy { read ${p.aggregate} ` +
    `requires ${p.gate} }\` guards, and declares no \`requires\` of its own, so its route would ` +
    `serve those rows to callers the policy refuses. Repeat that gate on the projection header ` +
    `(\`projection ${p.name} requires …\`), or write \`requires true\` to publish it on purpose.`,
  "loom.projection-folds-gated-events": (p: { name: unknown; aggregate: unknown; gate: unknown }) =>
    `projection '${p.name}' keeps what events of '${p.aggregate}' carry, and ` +
    `\`policy { read ${p.aggregate} requires ${p.gate} }\` guards '${p.aggregate}'. The projection ` +
    `declares no \`requires\`, so its routes serve that data to callers the policy refuses. Repeat ` +
    `the gate on the projection header (\`projection ${p.name} key: … requires …\`), or write ` +
    `\`requires true\` to publish it on purpose.`,
  "loom.projection-skips-read-gate#gated-source": (p: {
    name: unknown;
    kind: unknown;
    source: unknown;
  }) =>
    `projection '${p.name}' reads ${p.kind} '${p.source}', whose own \`requires\` guards its rows, ` +
    `and declares none, so its route would serve those rows to callers '${p.source}' refuses. ` +
    `Repeat the \`requires\` of '${p.source}' on the header of '${p.name}', or write ` +
    `\`requires true\` to publish it on purpose.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/query-checks.ts
  // ----------------------------------------------------------------------
  "loom.projection-gate-not-current-user": (p: { name: unknown; offending: unknown }) =>
    `projection '${p.name}': a \`requires\` gate runs before the query (no row exists ` +
    `yet), so it may only reference \`currentUser\` (and constants) — \`${p.offending}\` is not ` +
    "available here. Use `where` to scope which rows return; use `requires` to allow / deny " +
    "the caller.",

  "loom.instance-read-unpaged": (p: { handler: unknown; workflow: unknown; row: unknown }) =>
    `queryHandler '${p.handler}' answers every instance of workflow '${p.workflow}' at once, a list that grows with every start. Declare it \`: ${p.row} paged\`: the body stays as it is, and its route answers \`{ items, page, pageSize, total, totalPages }\`.`,
  "loom.projection-read-unpaged": (p: { handler: unknown; projection: unknown; row: unknown }) =>
    `queryHandler '${p.handler}' answers every row of projection '${p.projection}' at once, a list that grows with its source. Declare it \`: ${p.row} paged\`: the body stays as it is, and its route answers \`{ items, page, pageSize, total, totalPages }\`.`,
  "loom.instance-read-unpaged#computed": (p: { handler: unknown; workflow: unknown }) =>
    `queryHandler '${p.handler}' loads every instance of workflow '${p.workflow}' to compute its answer, and their number grows with every start. For one instance read \`${p.workflow}.instance(key)\`; for a count or a sum declare a projection that computes it in the database (\`from ${p.workflow} as w select total = count()\`) and read that with \`get()\`.`,
  "loom.projection-read-unpaged#computed": (p: {
    handler: unknown;
    projection: unknown;
    folded: boolean;
  }) =>
    `queryHandler '${p.handler}' loads every row of projection '${p.projection}' to compute its answer, and their number grows with its source. ${
      p.folded
        ? `For one row read \`${p.projection}.get(key)\``
        : "For one row load the aggregate it comes from"
    }; for a count or a sum declare a projection that computes it in the database (\`select total = count()\`) and read that with \`get()\`.`,
  "loom.paged-query-handler-shape": (p: { name: unknown; hint: unknown }) =>
    `queryHandler '${p.name}' returns a \`paged\` envelope, but its body is not a supported paged shape (\`let r = <Aggregate>.all(<Criterion | Retrieval>(args)); return r\`, \`let r = <Aggregate>.all(); return r\` for every row, or a \`<Projection>.all()\` or \`<Workflow>.instances()\` returned the same way), so no backend can generate it. ${p.hint}`,
  "loom.paged-list-unsupported": (p: { name: unknown; aggName: unknown }) =>
    `queryHandler '${p.name}' pages every '${p.aggName}' with \`<Aggregate>.all()\`, but a frozen backend hosts the context and pages only the list of a single-table relational aggregate, which '${p.aggName}' is not. Page a criterion or a named retrieval instead.`,
  "loom.paged-query-handler-shape#sorted-retrieval-shape": (p: {
    name: unknown;
    retrieval: unknown;
    aggName: unknown;
  }) =>
    `queryHandler '${p.name}' pages retrieval '${p.retrieval}', whose \`sort:\` is the page's default order — but '${p.aggName}' is not a single-table relational aggregate, and its paged read is taken in memory without that order. Drop the retrieval's \`sort:\` (the client orders through the route's \`sort\`/\`dir\`), or page a criterion instead.`,

  // src/ir/validate/checks/projection-foreign-source-checks.ts — a projection
  // joins only its own subdomain's rows, in its own deployable.
  "loom.projection-foreign-source#other-subdomain": (p: {
    projection: unknown;
    source: unknown;
    producer: unknown;
    subdomain: unknown;
    reader: unknown;
  }) =>
    `Projection '${p.projection}' reads '${p.producer}.${p.source}', which belongs to subdomain '${p.subdomain}', not '${p.reader}'. ` +
    "A projection reads only the contexts of its own subdomain; other subdomains never join in the database. " +
    `Fold a local copy from the published events of '${p.producer}', send one of its queries, or read it through its API.`,
  "loom.projection-foreign-source#other-deployable": (p: {
    projection: unknown;
    source: unknown;
    producer: unknown;
    deployable: unknown;
  }) =>
    `Projection '${p.projection}' reads '${p.producer}.${p.source}', but deployable '${p.deployable}' does not host '${p.producer}'. ` +
    "A read across deployables goes through the producer's API, which is not generated. " +
    `Host the projection's context where '${p.producer}' is.`,
  "loom.projection-abstract-source-unsupported": (p: {
    name: unknown;
    ctxName: unknown;
    base: unknown;
  }) =>
    `Query-time projection '${p.ctxName}.${p.name}' reads abstract aggregate '${p.base}', which ` +
    `has no polymorphic read: only the root of a 'sharedTable' hierarchy, or an 'ownTable' base, ` +
    `with at least one concrete has one. Read a concrete subtype, or the hierarchy's root.`,
  "loom.projection-abstract-source-unsupported#frozen-backend": (p: {
    name: unknown;
    ctxName: unknown;
    base: unknown;
    platform: unknown;
  }) =>
    `Query-time projection '${p.ctxName}.${p.name}' reads abstract aggregate '${p.base}' row by ` +
    `row (a 'from' with a per-row 'select', or a 'join'), which '${p.platform}' does not emit. ` +
    `Read the concrete subtypes, or host the projection on 'platform: node'.`,
  "loom.projection-cross-context-source-unsupported": (p: {
    name: unknown;
    ctxName: unknown;
    source: unknown;
    homeName: unknown;
    platform: unknown;
  }) =>
    `Query-time projection '${p.ctxName}.${p.name}' reads '${p.source}' row by row from ` +
    `context '${p.homeName}', but '${p.platform}' synthesises a per-row projection's source ` +
    `read only on a repository in the projection's own context. Declare the projection in ` +
    `'${p.homeName}', or aggregate it ('select n = count()', 'group by'), which reads the ` +
    `table directly.`,

  // The body walker attaches this code where it emits (`giveUp()` in
  // `src/generator/_walker/give-up.ts`), as codegen has no diagnostic channel.
  "loom.paged-envelope-unknown-member": (p: { member: unknown; known: unknown }) =>
    `A page body reads '.${p.member}' off a 'QueryView { paged: true }' binding.  That binding ` +
    `is the paged ENVELOPE, not a row and not a collection, and it carries only ${p.known} — ` +
    `every frontend would print '.${p.member}' verbatim against an object that has no such ` +
    `member.  Read the rows through '.items' (e.g. 'rows.items.count') or one of the page fields.`,

  // ----------------------------------------------------------------------
  // src/generator/_expr/target.ts — QueryEmissionRefusal (§F2, Wave 2
  // packet 2.4).  A construct outside a query-language renderer's declared
  // vocabulary (see QUERY_EMISSION_VOCABULARY) reached codegen — a validator
  // gap or a compiler bug, never a user mistake (the IR validator's
  // `firstNonQueryableNode`, or a backend-specific queryable gate, is what
  // keeps an ordinary `.ddd` program off this path).
  // ----------------------------------------------------------------------
  "loom.query-emission-invalid": (p: { mode: unknown; what: unknown }) =>
    `${p.mode}: ${p.what} is outside the declared query-emission vocabulary — ` +
    `the IR validator should have rejected this filter before codegen reached it.`,
} satisfies Record<string, MessageEntry>;
