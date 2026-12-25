// Riverpod READ-provider projector — the Flutter analogue of Feliz's
// `wire.ts` read collection (`collectPageReads`) + api-module emission.
//
// The view seam (`flutter-target.ts`) names the read a page issues
// (`ref.watch(<var>Provider)` yielding an `AsyncValue<…>`) and dispatches on it
// via the QueryView pack's `.when`.  This module emits the PROVIDER that
// binding resolves to: one Riverpod `FutureProvider` per distinct
// `QueryView { of: … }` read a ui's pages issue —
//
//   - a LIST read (`<handle>.<Agg>.all`) → `FutureProvider<List<Agg>>` that
//     GETs `${apiBase}/<plural>`, pulls `items` out of the paged envelope, and
//     maps each element through `Agg.fromJson` (Track A models).
//   - a byId read (`<handle>.<Agg>.byId(id)`) → `FutureProvider.family<Agg?,
//     String>` that GETs `${apiBase}/<plural>/$id` (404 → `null`).
//
// Fetch is over `package:http`; the API base URL comes from `AppConfig`
// (`lib/config.dart` — a compile-time `String.fromEnvironment('API_BASE_URL')`
// matching how `platform/flutter.ts` `composeService` injects it, defaulting to
// the same-origin `/api` proxy prefix).  Detection reuses the shared
// `tryDetectApiHook`, so the reads collected here name the same aggregates +
// vars the walker's `bindDataAccess` seam resolves through — the page's hoisted
// `ref.watch(<var>Provider)` and the emitted `<var>Provider` always agree.

import type { ExprIR, UiIR } from "../../ir/types/loom-ir.js";
import { AUDIT_ENTRY_TYPE } from "../../ir/util/audit-wire.js";
import { walkExprChildren } from "../../ir/util/walk.js";
import { lines } from "../../util/code-builder.js";
import { snake, upperFirst } from "../../util/naming.js";
import { routeSegmentFor } from "../../util/storage-names.js";
import { tryDetectApiHook } from "../_walker/api-hook-detector.js";
import { isEntityHistoryRead } from "../_walker/history-read.js";
import { isOfReadCall } from "../_walker/of-reads.js";
import { isPagedQuery } from "../_walker/paged-query.js";
import type { WalkerModel } from "../_walker/walker-model.js";
import { flutterHttpImport } from "./api-client.js";
import { workflowInstanceClass } from "./dart-model-emit.js";
import { readLocal } from "./spell-names.js";
/** One distinct read a ui issues, projected to everything the provider emitter
 *  needs.  Deduped by `varName` across every page of the ui. */
export interface FlutterRead {
  /** Provider-local var the page hoists + the body reads (`products`). */
  varName: string;
  /** Aggregate PascalCase model class (`Product`) — the `fromJson` target. */
  aggregate: string;
  /** True for a byId (single-record) read → a `.family<T?, String>` provider. */
  single: boolean;
  /** Collection route path RELATIVE to the api base (`/products`); a byId read
   *  appends `/$id`. */
  routePath: string;
  /** True when the backend's find returns the `Paged<T>` envelope (the
   *  paged-by-default auto-`findAll`, M-T2.6).  Such a read becomes a `.family`
   *  keyed by the query record, returns a `AppPage<T>` (items + totalPages),
   *  and is what makes a SERVER-DRIVEN `Table` possible: a sort or page tap
   *  writes page state, the family key changes, and Riverpod refetches. */
  paged: boolean;
  /** True when `GET /<aggs>` serves a BARE ARRAY rather than the `{items, …}`
   *  envelope — a declared `find all(): T[]`, whose signature says so.
   *
   *  Separate from `paged`, which asks whether THIS read threads page controls.
   *  A read can be unpaged against a paged route (an `.all` inside a plain
   *  list) and must still reach into `items`; only the wire shape decides how
   *  the body is decoded.  Casting a bare array to `Map<String, dynamic>` is a
   *  `_TypeError` on first load, and `flutter analyze` cannot see a wrong JSON
   *  shape — so this is read off the model rather than assumed. */
  bareList?: boolean;
  /** The derived entity-history read (`<api>.<Agg>.history(id)`, docs/audit.md)
   *  — a `.family<List<AuditEntry>, String>` keyed by the route id, fetching
   *  `GET <routePath>/$id/history`.  Its own flag because it fits no other
   *  branch: path-nested like `byId` but LIST-shaped, and a BARE array on the
   *  wire (never the paged `items` envelope — the JS clients parse
   *  `z.array(AuditEntry)`).  `aggregate` carries `AuditEntry`, so the
   *  `fromJson` call site needs no new branch. */
  history?: boolean;
  /** A query-time PROJECTION read (M-T1.3) rather than an aggregate
   *  read.  Deliberately its own flag rather than a reuse of `single`: a
   *  SINGLETON projection is single-SHAPED (one object, no envelope) yet
   *  paramless, while `single` here means "a byId `.family` keyed by a route
   *  id" — a projection has no id to key by.  `aggregate` carries the
   *  `<Proj>Row` class name, so the `fromJson` call site needs no new branch.
   *
   *  A list-shaped projection (a `group by` one, one row per group, or the
   *  shorthand form, the filtered source rows) is carried by `single: false`
   *  on the same flag. */
  projection?: boolean;
  /** A read-only WORKFLOW-INSTANCE read (`<Wf>.instances.all` /
   *  `<Wf>.instances.byId(id)`) — the reads the scaffolded `<Wf>InstancesList`
   *  / `<Wf>InstanceDetail` pages issue against
   *  `GET /workflows/<wf>/instances[/{id}]`.  Shaped exactly like an aggregate
   *  read (a BARE-array list, or a byId `.family` with 404 → null), so it rides
   *  those branches; `aggregate` carries the `<Wf>Instance` class.  Flagged
   *  because no single aggregate owns the row: any write may advance an
   *  instance, so it drops on every write. */
  workflowInstance?: boolean;
}

/** What the read collector resolves a ui's reads against: the walker model of
 *  the contexts the ui reaches, and the aggregates that serve their
 *  entity-history trail (`GET /<coll>/{id}/history`). */
export interface FlutterReadScope {
  readonly model: WalkerModel;
  readonly history: ReadonlySet<string>;
}

/** The provider-local var a detected api read resolves to (`Product` + `all` →
 *  `products`) — identical to the view seam's `apiVarName`, so the hoisted
 *  `ref.watch(<var>Provider)` and this emitter's `<var>Provider` line up. */
function readVarName(aggregate: string, operation: string): string {
  return readLocal(aggregate, operation);
}

/** Direct child expressions of `e`, from the shared `never`-checked walker —
 *  every expression slot, including each `match` arm (where a scaffolded filter
 *  bar hosts both of its reads).  Lambda-block statements are action bodies,
 *  never a read or form host, so the statement channel is not followed. */
function exprChildren(e: ExprIR): ExprIR[] {
  const out: ExprIR[] = [];
  walkExprChildren(e, { expr: (c) => out.push(c) });
  return out;
}

/** Every READ-BEARING `of:` argument in a page body, in tree order.
 *
 *  Which primitives those are is the REGISTRY's answer (`readsOf`), not a list
 *  kept here — see `_walker/of-reads.ts`.  Miss one and a page whose only read
 *  is that primitive imports `providers.dart` while watching a provider the emitter
 *  never wrote: two `flutter analyze` errors (`uri_does_not_exist`,
 *  `undefined_identifier`), not a silent degradation. */
function queryViewOfArgs(body: ExprIR): ExprIR[] {
  const out: ExprIR[] = [];
  const walk = (e: ExprIR): void => {
    if (isOfReadCall(e)) {
      const names = e.argNames ?? [];
      const idx = names.indexOf("of");
      if (idx >= 0 && e.args[idx]) out.push(e.args[idx]!);
    }
    for (const c of exprChildren(e)) walk(c);
  };
  walk(body);
  return out;
}

/** Collect the reads a ui issues — deduped by `varName` across the whole ui.
 *  Aggregate-rooted reads (`<handle>.<Agg>.all` / `.byId(id)` / a named find),
 *  query-time PROJECTION reads (`<handle>.<Proj>`) and WORKFLOW-INSTANCE reads
 *  (`<Wf>.instances.all` / `.byId(id)`) each project a provider.  Detection
 *  runs against the same aggregates, projections and workflows the page walk
 *  resolves through, so every `ref.watch(<var>Provider)` a page hoists names a
 *  provider emitted here.
 *
 *  Both PAGE and user-COMPONENT bodies are scanned: a `component X() { body:
 *  QueryView { of: Api.Order.all, … } }` hosts its read exactly as a page does
 *  (`component-emit.ts` emits it as a `ConsumerWidget` whose `build` hoists the
 *  same `ref.watch(<var>Provider)`), so the provider it watches has to be in
 *  `providers.dart`.  A read-bearing component whose provider is missing is
 *  dropped whole — declaration AND every call site — leaving the page on the
 *  "unknown layout component" comment. */
export function collectFlutterReads(ui: UiIR | undefined, scope: FlutterReadScope): FlutterRead[] {
  if (!ui) return [];
  const { model } = scope;
  const apiParamNames = new Set((ui.apiParams ?? []).map((p) => p.name));
  const aggregatesByName = new Set(model.aggregates.keys());
  // The readable projections the walker's detector resolves too, so a page
  // that resolves a projection read and this collector cannot disagree about
  // which projections are readable.
  const projectionsByName = model.readableProjectionSet;
  // The page walk arms the detector's workflow-instance patterns with every
  // workflow the ui reaches; the collector must arm them identically.
  const workflowsByName = model.workflows;
  const detCtx = { apiParamNames, aggregatesByName, projectionsByName, workflowsByName };
  const pagedCtx = { ...detCtx, model };
  const out: FlutterRead[] = [];
  const seen = new Set<string>();
  const bodies = [
    ...(ui.pages ?? []).map((p) => p.body),
    ...(ui.components ?? []).map((c) => c.body),
  ];
  for (const body of bodies) {
    if (!body) continue;
    for (const ofArg of queryViewOfArgs(body)) {
      const detected = tryDetectApiHook(ofArg, detCtx);
      if (detected?.kind === "projection") {
        // Paramless by construction — the projection IS the row, so there is
        // no id and no query key, and the provider is the bare
        // `FutureProvider` rather than any `.family`.
        const varName = readVarName(detected.aggregateName, detected.operation);
        if (seen.has(varName)) continue;
        seen.add(varName);
        out.push({
          varName,
          aggregate: `${upperFirst(detected.aggregateName)}Row`,
          single: !model.listShapedProjections.has(detected.aggregateName),
          routePath: `/projections/${snake(detected.aggregateName)}`,
          paged: false,
          projection: true,
        });
        continue;
      }
      if (detected?.kind === "workflow-instance") {
        const varName = readVarName(detected.aggregateName, detected.operation);
        if (seen.has(varName)) continue;
        seen.add(varName);
        out.push({
          varName,
          aggregate: workflowInstanceClass(detected.aggregateName),
          single: detected.operation === "byId",
          routePath: `/workflows/${snake(detected.aggregateName)}/instances`,
          paged: false,
          // The instance list is the rows themselves, never the paged envelope.
          bareList: true,
          workflowInstance: true,
        });
        continue;
      }
      if (detected?.kind !== "aggregate") continue;
      // The derived entity-history read (docs/audit.md).  Not a lifecycle op
      // and not in `repo.finds` (`historyFind` sits BESIDE it), so the
      // lifecycle branch below is blind to it — without this arm the walker
      // references `<agg>HistoryProvider` for a provider this collector never
      // emits.  Gated on the SHARED predicate the walker uses plus the
      // aggregate actually serving its history trail.
      if (
        isEntityHistoryRead(ofArg, aggregatesByName) &&
        scope.history.has(detected.aggregateName)
      ) {
        const varName = readVarName(detected.aggregateName, detected.operation);
        if (seen.has(varName)) continue;
        seen.add(varName);
        out.push({
          varName,
          aggregate: AUDIT_ENTRY_TYPE,
          single: false,
          routePath: `/${routeSegmentFor(detected.aggregateName)}`,
          paged: false,
          history: true,
        });
        continue;
      }
      // Only `all` / `byId` reach here: every other aggregate read (a paged
      // criterion / retrieval find) has no route a Flutter client reaches, which
      // `loom.ui-read-unresolved#unrouted` refuses before this runs.
      if (detected.operation !== "all" && detected.operation !== "byId") continue;
      const varName = readVarName(detected.aggregateName, detected.operation);
      if (seen.has(varName)) continue;
      seen.add(varName);
      // Paged-ness comes from the SHARED derivation the walker also calls, so
      // the provider's shape, the call site's args and the body's member reads
      // cannot disagree about whether this read is paged.
      out.push({
        varName,
        aggregate: upperFirst(detected.aggregateName),
        single: detected.operation === "byId",
        routePath: `/${routeSegmentFor(detected.aggregateName)}`,
        paged: detected.operation !== "byId" && isPagedQuery(ofArg, pagedCtx),
        bareList: detected.operation === "all" && !model.isPagedAll(detected.aggregateName),
      });
    }
  }
  return out;
}

/** `lib/config.dart` — the API-base config + a `Uri` builder.  `apiBaseUrl` is
 *  a compile-time `String.fromEnvironment('API_BASE_URL')` (settable via
 *  `--dart-define`), defaulting to the same-origin `/api` proxy prefix the
 *  other Loom frontends fetch relative.  `apiUri` joins a route path onto it:
 *  an absolute base (`http://host/api`) parses straight; a root-relative base
 *  (`/api`) resolves against `Uri.base`, keeping its leading slash so it lands
 *  at the document's origin, not beneath the page's own path (a gateway part
 *  at `/mob/`, or a page the sign-in round trip left under `/api/auth/`). */
export function renderAppConfig(): string {
  return `${lines(
    "// API-base configuration for the generated Flutter app (Loom).  Do not edit.",
    "",
    "class AppConfig {",
    "  const AppConfig._();",
    "",
    "  static const String apiBaseUrl =",
    "      String.fromEnvironment('API_BASE_URL', defaultValue: '/api');",
    "}",
    "",
    "/// Build the request [Uri] for an API [path] (leading-slash, e.g. `/products`).",
    "Uri apiUri(String path) {",
    "  const base = AppConfig.apiBaseUrl;",
    "  final relativePath = path.startsWith('/') ? path.substring(1) : path;",
    "  final joined = base.endsWith('/') ? '$base$relativePath' : '$base/$relativePath';",
    "  if (joined.startsWith('http://') || joined.startsWith('https://')) {",
    "    return Uri.parse(joined);",
    "  }",
    "  return Uri.base.resolve(joined);",
    "}",
  )}\n`;
}

/** Emit one Riverpod read provider — a list `FutureProvider<List<T>>` (GET the
 *  collection, unwrap the paged `items` envelope, map `T.fromJson`), or a byId
 *  `FutureProvider.family<T?, String>` (GET `/<coll>/$id`, 404 → `null`). */
function renderReadProvider(read: FlutterRead): string {
  const { aggregate, varName, routePath } = read;
  // The entity-history read — a `.family` keyed by the route id like `byId`,
  // but LIST-shaped and path-nested (`GET /<coll>/$id/history` reads
  // `audit_records`, not the aggregate table), and a BARE array on the wire
  // (the JS clients parse `z.array(AuditEntry)` — never the paged `items`
  // envelope), so neither the byId branch (returns `T?`) nor the list branch
  // (unwraps the envelope) can serve it.  No 404 → null arm: an entity with no
  // trail is an EMPTY array, which is what routes the QueryView to its
  // "No history yet." branch.
  if (read.history) {
    return lines(
      `final ${varName}Provider =`,
      `    FutureProvider.family<List<${aggregate}>, String>((ref, id) async {`,
      `  final __response__0 = await http.get(apiUri('${routePath}/$id/history'));`,
      "  if (__response__0.statusCode != 200) {",
      `    throw Exception('GET ${routePath}/$id/history failed (\${__response__0.statusCode})');`,
      "  }",
      "  final rows = jsonDecode(__response__0.body) as List<dynamic>;",
      "  return rows",
      `      .map((e) => ${aggregate}.fromJson(e as Map<String, dynamic>))`,
      "      .toList();",
      "});",
    );
  }
  // A projection fetches one fixed URL with nothing to key on, so it is a PLAIN
  // `FutureProvider` — which is also what the call site already emits for it
  // (`renderDataBindings` watches the bare `<var>Provider` when a read renders
  // no args).
  if (read.projection) {
    // A SINGLETON projection returns ONE object and a GROUPED one a bare array
    // — neither is the paged `{items: […]}` envelope a `.all` read unwraps, and
    // neither takes an argument.  A parameterless find is the same shape: the
    // backend emits `c.json(result.map(toWire))`, a BARE array, so it decodes
    // like the grouped projection rather than like `.all`.  Tested BEFORE the
    // `single` branch below, which means "byId `.family` keyed by a route id":
    // neither a projection nor a named find has one.
    //
    // The singleton yields `Row?`, not `Row`, for the same reason Feliz lifts
    // it into `Row option`: the walker renders a `QueryView`'s authored
    // `empty:` slot as a `== null` guard on the bound value, and against a
    // NON-nullable Dart type that comparison is a dead-code warning
    // (`unnecessary_null_comparison`) — `flutter analyze` fails on it, and
    // dropping the guard instead would silently discard markup the author
    // wrote.  404 → null keeps the branch genuinely reachable, exactly as the
    // byId provider below does.
    const returnType = read.single ? `${aggregate}?` : `List<${aggregate}>`;
    return lines(
      `final ${varName}Provider = FutureProvider<${returnType}>((ref) async {`,
      `  final __response__0 = await http.get(apiUri('${routePath}'));`,
      read.single ? "  if (__response__0.statusCode == 404) return null;" : null,
      "  if (__response__0.statusCode != 200) {",
      `    throw Exception('GET ${routePath} failed (\${__response__0.statusCode})');`,
      "  }",
      ...(read.single
        ? [
            `  return ${aggregate}.fromJson(jsonDecode(__response__0.body) as Map<String, dynamic>);`,
          ]
        : [
            "  final rows = jsonDecode(__response__0.body) as List<dynamic>;",
            "  return rows",
            `      .map((e) => ${aggregate}.fromJson(e as Map<String, dynamic>))`,
            "      .toList();",
          ]),
      "});",
    );
  }
  if (read.single) {
    return lines(
      `final ${varName}Provider = FutureProvider.family<${aggregate}?, String>((ref, id) async {`,
      `  final __response__0 = await http.get(apiUri('${routePath}/$id'));`,
      "  if (__response__0.statusCode == 404) return null;",
      "  if (__response__0.statusCode != 200) {",
      `    throw Exception('GET ${routePath}/$id failed (\${__response__0.statusCode})');`,
      "  }",
      `  return ${aggregate}.fromJson(jsonDecode(__response__0.body) as Map<String, dynamic>);`,
      "});",
    );
  }
  if (read.paged) {
    // SERVER-DRIVEN list: a `.family` keyed by the query record.  Riverpod
    // caches per key and refetches when it changes, so a sort or page tap is
    // just a state write — the same "let the server do it" shape the Phoenix
    // LiveView leg uses, expressed in Riverpod instead of assigns.
    //
    // The key is a Dart RECORD, which matters: `.family` compares keys by
    // `==`, and records have structural equality for free.  A class without a
    // hand-written `==` would miss the cache on every rebuild and refetch
    // forever.
    return lines(
      `final ${varName}Provider =`,
      `    FutureProvider.family<__AppPage<${aggregate}>, __QueryView>((ref, query) async {`,
      `  final __response__0 = await http.get(apiUri('${routePath}').replace(queryParameters: {`,
      "    'page': '${query.page}',",
      "    'pageSize': '${query.pageSize}',",
      "    if (query.sort.isNotEmpty) 'sort': query.sort,",
      "    if (query.dir.isNotEmpty) 'dir': query.dir,",
      "  }));",
      "  if (__response__0.statusCode != 200) {",
      `    throw Exception('GET ${routePath} failed (\${__response__0.statusCode})');`,
      "  }",
      `  return __AppPage.fromJson(__response__0.body, ${aggregate}.fromJson);`,
      "});",
    );
  }
  return lines(
    `final ${varName}Provider = FutureProvider<List<${aggregate}>>((ref) async {`,
    `  final __response__0 = await http.get(apiUri('${routePath}'));`,
    "  if (__response__0.statusCode != 200) {",
    `    throw Exception('GET ${routePath} failed (\${__response__0.statusCode})');`,
    "  }",
    // A declared `find all(): T[]` serves the rows themselves; the
    // paged-by-default auto-`findAll` wraps them in `{items, …}`.
    ...(read.bareList
      ? ["  final items = jsonDecode(__response__0.body) as List<dynamic>;"]
      : [
          "  final body = jsonDecode(__response__0.body) as Map<String, dynamic>;",
          "  final items = body['items'] as List<dynamic>;",
        ]),
    "  return items",
    `      .map((e) => ${aggregate}.fromJson(e as Map<String, dynamic>))`,
    "      .toList();",
    "});",
  );
}

/** The paged-read vocabulary: the query key and the decoded envelope.
 *
 *  `QueryView` is a named RECORD, not a class — `.family` keys are compared by
 *  `==`, and records give structural equality for free.  `AppPage` carries the
 *  page COUNT alongside the rows, which is what a server-driven pager needs to
 *  know whether "Next" is live; the unpaged provider shape (a bare `List<T>`)
 *  cannot express that, which is why `Table`'s pager was unreachable on Flutter
 *  however the seam behaved. */
const PAGED_PREAMBLE = lines(
  "/// Query key for a server-paged read.  A record so Riverpod's `.family`",
  "/// caches by VALUE — a class without a hand-written `==` would miss the",
  "/// cache on every rebuild and refetch forever.",
  "typedef __QueryView = ({int page, int pageSize, String sort, String dir});",
  "",
  "/// One page of a server-paged read: the rows plus the WHOLE page-metadata",
  "/// half of the `paged` wire envelope.  The pager only needs `totalPages`,",
  "/// but a page body can read any of them off its `QueryView` binding",
  '/// (`rows.total` — a "N results" label), and a member that is not decoded',
  "/// here is a member the DSL cannot reach.",
  "/// `totalPages` is clamped to at least 1 so an empty collection still reads",
  '/// "Page 1 of 1" rather than "of 0".',
  "class __AppPage<T> {",
  "  const __AppPage({",
  "    required this.items,",
  "    required this.page,",
  "    required this.pageSize,",
  "    required this.total,",
  "    required this.totalPages,",
  "  });",
  "",
  "  final List<T> items;",
  "  final int page;",
  "  final int pageSize;",
  "  final int total;",
  "  final int totalPages;",
  "",
  "  static __AppPage<T> fromJson<T>(",
  "    String body,",
  "    T Function(Map<String, dynamic>) fromItem,",
  "  ) {",
  "    final json = jsonDecode(body) as Map<String, dynamic>;",
  "    final items = (json['items'] as List<dynamic>)",
  "        .map((e) => fromItem(e as Map<String, dynamic>))",
  "        .toList();",
  "    final pages = (json['totalPages'] as num?)?.toInt() ?? 1;",
  "    return __AppPage<T>(",
  "      items: items,",
  "      page: (json['page'] as num?)?.toInt() ?? 1,",
  "      pageSize: (json['pageSize'] as num?)?.toInt() ?? items.length,",
  "      total: (json['total'] as num?)?.toInt() ?? items.length,",
  "      totalPages: pages < 1 ? 1 : pages,",
  "    );",
  "  }",
  "}",
);

/** The call every successful write emits; the page shells sniff it to import
 *  `providers.dart` on demand. */
export const FLUTTER_INVALIDATE_MARKER = "invalidateQueries(";

/** `lib/providers.dart` for a ui with no read providers whose pages still call the
 *  cache-drop entry points (nothing to drop). */
export function renderReadsInvalidationOnly(): string {
  return `${lines(
    "// Cache-drop entry points; this ui issues no reads.  Generated by the Loom",
    "// Flutter target; do not edit.",
    "",
    "import 'package:flutter/widgets.dart';",
    "import 'package:flutter_riverpod/flutter_riverpod.dart';",
    "",
    renderInvalidation([]),
  )}\n`;
}

/** The cache-drop entry points every successful write calls.  A read provider
 *  is cached for as long as a page watches it, and a page under a pushed route
 *  stays mounted, so without this a detail page shows pre-operation state and a
 *  list omits the row a create just added.
 *
 *  `invalidateQueriesIn(container, 'Order')` drops that aggregate's list + by-id
 *  reads (a `.family` invalidates every key); a read that is not owned by one
 *  aggregate — a projection aggregates across them, an entity history belongs to
 *  its record, a workflow instance advances on any write — drops on every write, and no aggregate (a workflow, which may
 *  touch any of them) drops every read. */
function renderInvalidation(reads: readonly FlutterRead[]): string {
  const spansAggregates = (r: FlutterRead): boolean =>
    r.projection === true || r.history === true || r.workflowInstance === true;
  const shared = reads.filter(spansAggregates);
  const owned = new Map<string, FlutterRead[]>();
  for (const r of reads) {
    if (spansAggregates(r)) continue;
    const group = owned.get(r.aggregate);
    if (group) group.push(r);
    else owned.set(r.aggregate, [r]);
  }
  return lines(
    "/// Drops the cached reads a write made stale — [aggregate]'s, or all of them",
    "/// when null.  Reads that span aggregates (projections, entity histories) drop",
    "/// on every write.",
    "void invalidateQueriesIn(ProviderContainer container, [String? aggregate]) {",
    ...[...owned].flatMap(([agg, group]) => [
      `  if (aggregate == null || aggregate == '${agg}') {`,
      ...group.map((r) => `    container.invalidate(${r.varName}Provider);`),
      "  }",
    ]),
    ...shared.map((r) => `  container.invalidate(${r.varName}Provider);`),
    "}",
    "",
    "/// [invalidateQueriesIn] for the app's own container, from a widget callback.",
    "void invalidateQueries(BuildContext context, [String? aggregate]) =>",
    "    invalidateQueriesIn(ProviderScope.containerOf(context, listen: false), aggregate);",
  );
}

/** Emit `lib/providers.dart` — every read provider a ui's pages issue, over
 *  `package:http` + the Track A `fromJson` models.  Returns "" when the ui has
 *  no reads (the caller then emits neither this file nor `lib/config.dart`). */
export function renderReadProviders(
  reads: readonly FlutterRead[],
  /** True when the deployable authenticates its api calls — `auth: ui` against
   *  an `auth: required` target with a declared `user { }`.  The generated
   *  library then imports the credentialed `api_client.dart` drop-in instead of
   *  `package:http/http.dart`, which credentials EVERY call site at once
   *  (D-FLUTTER-BEARER).  False keeps the emitted bytes identical. */
  credentialed = false,
): string {
  if (reads.length === 0) return "";
  const blocks = reads.map(renderReadProvider);
  const pagedPreamble = reads.some((r) => r.paged) ? [PAGED_PREAMBLE, ""] : [];
  return `${lines(
    "// Riverpod read providers — one FutureProvider per QueryView read, fetching",
    "// over package:http and mapping the Track A wire models. Generated by the",
    "// Loom Flutter target; do not edit.",
    "",
    "import 'dart:convert';",
    "",
    "import 'package:flutter/widgets.dart';",
    "import 'package:flutter_riverpod/flutter_riverpod.dart';",
    flutterHttpImport(credentialed),
    "",
    "import 'config.dart';",
    "import 'models.dart';",
    "",
    ...pagedPreamble,
    ...blocks.flatMap((b, i) => (i === 0 ? [b] : ["", b])),
    "",
    renderInvalidation(reads),
  )}\n`;
}
