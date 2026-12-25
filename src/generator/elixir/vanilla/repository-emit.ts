// ---------------------------------------------------------------------------
// Vanilla Repository emit — per-aggregate
// `lib/<app>/<ctx>/<agg>_repository.ex`.  Slices 1, 8 of
// vanilla-foundation-tdd-plan.md.
//
// Plain Ecto.Repo queries returning `{:ok, _} | {:error, _}` results.
// Custom finds emit one fn per
// repository `find` declaration alongside the CRUD seam — a
// parameterised Ecto query, return shape matched to the find's
// declared type (`Customer?` → `RepoRecords.one(query)`; `Customer[]` →
// `RepoRecords.all(query)`).  The matching context defdelegate is emitted by
// `context-emit.ts` so a workflow's `repo-let` lowering can call it.
// ---------------------------------------------------------------------------

import { declaredCreateParamNames } from "../../../ir/enrich/wire-projection.js";
import type { CachedByIdRead } from "../../../ir/plan/cache.js";
import { clientSortTieBreak, singleReadOrder } from "../../../ir/plan/index.js";
import { withPageMethodNames } from "../../../ir/plan/query-method.js";
import { hasIgnoring } from "../../../ir/plan/row-scope.js";
import { codePointSortFields } from "../../../ir/plan/sort-order.js";
import {
  PAGED_DEFAULT_PAGE,
  PAGED_DEFAULT_PAGE_SIZE,
  pagedReturn,
} from "../../../ir/stdlib/generics.js";
import type {
  AggregateIR,
  BoundedContextIR,
  FindIR,
  RepositoryIR,
  SystemIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import { findRaisesNotFound } from "../../../ir/util/key-lookup.js";
import { missingClaimMessage, requiredClaimStamps } from "../../../ir/util/principal-stamp.js";
import { defaultSortOrder, sortableFields } from "../../../ir/util/sortable-fields.js";
import { stampEventsFor } from "../../../ir/util/stamped-fields.js";
import { snake } from "../../../util/naming.js";
import { ROW_VERSION_COLUMN } from "../../../util/row-version.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import type { SourceMapRecorder } from "../../_trace/sourcemap.js";
import { contextFile } from "../layout.js";
import { type RenderCtx, renderExpr } from "../render-expr.js";
import {
  renderVanillaHistoryMapper,
  renderVanillaHistoryReader,
  vanillaHistoryFind,
} from "./audit-history-emit.js";
import { renderPolymorphicReader } from "./base-reader.js";
import { type ByIdCacheReads, renderEvictPipe } from "./by-id-cache-emit.js";
import {
  aggregateUsesPrincipalContextFilter,
  findUsesPrincipal,
  listUsesPrincipal,
  vanillaWriteScopeFilter,
} from "./capability-filter.js";
import { aggregateNeedsUpdateChangeset } from "./changeset-emit.js";
import { isVanillaDocAgg, renderDocRepository } from "./document-emit.js";
import { isEventSourced } from "./eventsourced-emit.js";
import { isAbstractBase, tphKind } from "./inheritance-emit.js";
import { renderUpdateProvenanceCapture, updateCapturesProvenance } from "./provenance-emit.js";
import { containmentPreloadRels, readPreloadRels } from "./read-preload.js";
import { readOpts } from "./read-scope-emit.js";
import { withRecordsAlias } from "./records-emit.js";
import { refAdmissionHelpers, refAdmissionPipe, refConstraintPipe } from "./ref-admission.js";
import {
  containsRefCollField,
  foreignRefCollFields,
  hasLocalRefColls,
  hasRefColls,
  preloadList,
  putAssocLines,
  refCollRepoHelpers,
} from "./ref-collection-emit.js";
import { emitsRestDelete } from "./rest-surface.js";
import { guardsWrite, renderSaveGuards } from "./save-precondition-ex.js";
import {
  aggregateHasStamps,
  stampPutChanges,
  stampUsesPrincipal,
  stampUsesPrincipalFor,
} from "./stamp-emit.js";
import { savesLockVersion } from "./version-check-ex.js";

const N = DOMAIN_NAMES.elixir;

export function emitVanillaRepositories(
  appModule: string,
  ctx: BoundedContextIR,
  out: Map<string, string>,
  sys?: SystemIR,
  principalIdKey = "id",
  sourcemap?: SourceMapRecorder,
  cached: ByIdCacheReads = new Map(),
): void {
  const ctxModule = N.type(ctx.name);
  const pool = ctx.aggregates;
  for (const agg of ctx.aggregates) {
    // Event-sourced aggregates get an event-store repository from
    // `eventsourced-emit.ts` (load+fold reads, append writes) instead.
    if (isEventSourced(agg)) continue;
    const aggSnake = N.stem(agg.name);
    const ctxSnake = N.stem(ctx.name);
    const appSnake = appModule.replace(/([A-Z])/g, (_, c, i) => (i ? "_" : "") + c.toLowerCase());
    const declared = (ctx.repositories ?? []).find((r) => r.aggregateName === agg.name);
    const repo = declared && withPageMethodNames(declared);
    // An abstract inheritance base is never instantiated — it gets a READ-ONLY
    // polymorphic reader (`find all <Base>`), not the CRUD seam.  TPH reads the
    // shared table in one query and loads each row by `kind`; TPC merges the
    // concretes' scoped reads (base-reader.ts).
    const content = isAbstractBase(agg)
      ? renderPolymorphicReader(appModule, ctxModule, agg, ctx, sys)
      : isVanillaDocAgg(agg, ctx, sys)
        ? renderDocRepository(
            appModule,
            ctxModule,
            agg,
            customFindsOf(repo),
            principalIdKey,
            cached.get(agg.name),
          )
        : renderRepository(
            appModule,
            ctxModule,
            agg,
            repo,
            principalIdKey,
            ctx,
            pool,
            sys,
            cached.get(agg.name),
          );
    // The row's audit trail and its per-caller mapper live beside the entity
    // read the trail resolves through.
    const withHistory =
      !isAbstractBase(agg) && !isVanillaDocAgg(agg, ctx, sys) && vanillaHistoryFind(ctx, agg)
        ? content.replace(
            /\nend\n?$/,
            `\n\n${renderVanillaHistoryReader(appModule, agg, aggregateUsesPrincipalContextFilter(agg))}\n\n${renderVanillaHistoryMapper(appModule, ctx, agg)}\nend\n`,
          )
        : content;
    const path = contextFile(appSnake, ctxSnake, `${aggSnake}_repository.ex`);
    out.set(path, withHistory);
    sourcemap?.file(path, withHistory, repo?.origin ?? agg.origin, `${ctx.name}.${agg.name}`);
  }
}

/** Custom finds the repository module emits — the enrichment-synthesized
 *  `all` find is dropped (the existing `list/0` CRUD seam already covers
 *  it; emitting `all/0` would collide with the defdelegate). */
export function customFindsOf(repo: RepositoryIR | undefined): FindIR[] {
  return (repo?.finds ?? []).filter((f) => f.name !== "all");
}

/** Does the find's declared return type produce ZERO-OR-ONE record
 *  (vs a list)?  `Customer?` lowers to `{kind:"optional", inner:entity}`;
 *  `Customer` (rare in finds but admissible) is a bare entity; a union find
 *  (`Customer or NotFound`) is also a single-get — the absent variant is the
 *  `nil` case, translated at the controller.  Anything else (array) is a list. */
function isSingleReturn(t: TypeIR): boolean {
  if (t.kind === "optional" && t.inner.kind === "entity") return true;
  if (t.kind === "entity") return true;
  return t.kind === "union";
}

function renderRepository(
  appModule: string,
  ctxModule: string,
  agg: AggregateIR,
  repo: RepositoryIR | undefined,
  principalIdKey: string,
  ctx?: BoundedContextIR,
  pool: readonly AggregateIR[] = ctx?.aggregates ?? [agg],
  sys?: SystemIR,
  cache?: CachedByIdRead,
): string {
  const aggModule = `${appModule}.${ctxModule}.${N.type(agg.name)}`;
  // Every write ends in the aggregate's cache eviction when its by-id read is
  // cached (the plan's `evictOn`: `save` = insert / update / persist_change).
  const evict = renderEvictPipe(appModule, cache);
  const repoMod = `${aggModule}Repository`;
  const contextModule = `${appModule}.${ctxModule}`;
  // TPH (`sharedTable`) concrete: every row lives in the shared base table
  // (`parties`) discriminated by `kind`, so the schema points there.  Reads MUST
  // filter `record.kind == "<Concrete>"` (else `RepoRecords.all(Customer)` would also
  // return vendors), and inserts MUST stamp `kind` so the row is routable.  This
  // is the runtime half of the §8 fix — the schema change alone would read every
  // subtype's rows back as the wrong struct.
  const kind = tphKind(agg, pool);

  // Relational entity-part containments (§11c) are `has_many`/`has_one`
  // associations — preloaded on every read so the wire shape materialises (an
  // unloaded association serialises as `%Ecto.Association.NotLoaded{}`, which
  // Jason can't encode → 500).  Empty on an embedded aggregate (the parts fold
  // into the jsonb column and load with the row).  Part-in-part nests the
  // preload (`lines: :tags`), so keyword (nested) entries trail the atoms — the
  // update path preloads the SAME shape before `cast_assoc`.  (Value-object
  // collections fold into the shared `readPreloadRels` list below alongside
  // these.)
  const containmentSplit = containmentPreloadRels(agg, ctx, sys);
  const containmentRels = [...containmentSplit.flat, ...containmentSplit.nested];

  // Lifecycle stamps (`with audit`/`auditable`, `stamp onCreate/onUpdate`) →
  // `put_change` pipe lines on the changeset right before the Repo write.  A
  // stamp that references the principal threads `current_user` into the write
  // seam (the analogue of the read-side `current_user \\ nil` for tenancy
  // filters); a non-principal stamp (`createdAt := now()`) needs no actor.  On
  // insert only the onCreate stamps apply, on update only the onUpdate stamps.
  const hasStamps = aggregateHasStamps(agg);
  const stampPrincipal = stampUsesPrincipal(agg);
  // The insert seam keeps the arity but only USES the actor when an `onCreate`
  // stamp reads it, for the same `--warnings-as-errors` reason as the update seam.
  const stampActorParam = stampPrincipal
    ? `, ${stampUsesPrincipalFor(agg, stampEventsFor("insert")) ? "" : "_"}current_user \\\\ nil`
    : "";
  // The update seam keeps the same arity (callers thread the actor whenever
  // ANY stamp is principal-valued) but only USES the actor when an
  // `onUpdate` stamp reads it — an onCreate-only principal stamp (tenantOwned)
  // would otherwise leave `current_user` unused and fail
  // `mix compile --warnings-as-errors`.
  const updateStampActorParam = stampPrincipal
    ? `, ${stampUsesPrincipalFor(agg, stampEventsFor("update")) ? "" : "_"}current_user \\\\ nil`
    : "";
  const insertStamps = stampPutChanges(
    agg,
    stampEventsFor("insert"),
    contextModule,
    principalIdKey,
    "    ",
  );
  const updateStamps = stampPutChanges(
    agg,
    stampEventsFor("update"),
    contextModule,
    principalIdKey,
    "    ",
  );

  const finds = customFindsOf(repo);
  // A principal (tenancy) `filter` threads `current_user` (from the request) into
  // the scoped reads; a non-principal filter (soft-delete) needs no actor.  Only
  // principal aggregates gain the extra `current_user \\ nil` parameter — every
  // other repository stays byte-identical.  The `\\ nil` default keeps internal
  // callers (workflows) compiling and fail-closed (a nil actor scopes to no rows).
  const principal = aggregateUsesPrincipalContextFilter(agg);
  // Every read starts from the schema's `base_query/0` (discriminator +
  // non-bypassable restrictions); `Repo.prepare_query/3` applies the rest, so
  // no read here spells a restriction (read-scope-emit.ts).
  const baseQuery = `${aggModule}.base_query()`;
  // The read opts of a principal-scoped read: the request actor, explicit.
  const actorOpts = principal ? readOpts({ principal: "current_user" }) : "";
  // The WRITE-scope command-load filter (authorization) — null
  // unless the aggregate's write scope is narrower than its read scope.  When
  // present, a `find_by_id_for_write` mirrors `find_by_id` but scopes on it
  // INSTEAD of the read restrictions (`skip_filters: :all`).
  const writeScope = vanillaWriteScopeFilter(agg, contextModule, ctx?.aggregates ?? []);
  // On insert, a TPH concrete stamps its `kind` discriminator (the migration's
  // NOT-NULL text column) so the shared-table row is routable back to this
  // subtype.  `kind` isn't a cast field (it's not a declared aggregate column),
  // so `put_change` it onto the changeset directly.
  const kindStamp = kind
    ? `\n    |> Ecto.Changeset.put_change(:kind, ${JSON.stringify(kind)})`
    : "";
  // Reference collections (`X id[]` → `many_to_many`) need `import Ecto.Query`
  // for the id-list resolution (`from(t in Target, where: t.id in ^ids)`) and
  // `RepoRecords.preload(...)` on every read so the serializer sees the loaded ids.
  const refColls = hasRefColls(agg);
  // Reads preload the value-collection `has_many`, the relational-containment
  // `has_many`/`has_one`, AND the reference-collection `many_to_many` in one
  // round-trip, so the serializer materialises every wire field (an unloaded
  // assoc serialises as `%Ecto.Association.NotLoaded{}`).  Shared with the
  // query-time projection read (`read-preload.ts`) — both project the same wireShape.
  const preloadRels = readPreloadRels(agg, ctx, sys);
  const preload =
    preloadRels.length > 0 ? ` |> RepoRecords.preload([${preloadRels.join(", ")}])` : "";
  const findFns = finds.map((f) =>
    renderFindFn(
      f,
      agg,
      aggModule,
      contextModule,
      // A find whose OWN `where` reads `currentUser` needs the actor threaded
      // just as much as one scoped by a principal capability filter — without it
      // the rendered `^(current_user && …)` pin names a variable the function
      // never bound ("undefined variable current_user" at `mix compile`).
      principal || findUsesPrincipal(f, pool),
      preload,
      pool,
    ),
  );
  const findBlock = findFns.length > 0 ? `\n\n${findFns.join("\n\n")}\n` : "";

  // Reference-collection (`X id[]` → `many_to_many`) wiring on the write seam:
  // resolve the incoming id list to target structs and `put_assoc` them.  Insert
  // and the named-op persist start from a fresh / loaded record; update preloads
  // the existing association first so `put_assoc` can replace it cleanly.
  const refAssocLines = putAssocLines(appModule, ctxModule, agg, "    ", pool);
  const insertPutAssoc = refAssocLines.length > 0 ? `\n${refAssocLines.join("\n")}` : "";
  const updatePutAssoc = insertPutAssoc;
  // The insert result must preload the SAME wire-shape associations the reads do.
  // `Repo.insert` returns the struct with any association the create body didn't
  // touch still `%Ecto.Association.NotLoaded{}` — e.g. an empty containment (the
  // reads preload it, `update` preloads it before its changeset, but a fresh
  // insert never did) — and the serializer's `Map.from_struct` then hands that
  // sentinel to Jason, which raises `cannot encode association … not loaded`.
  // Preloading is idempotent: `Repo.preload` skips relationships already loaded
  // by `put_assoc`/`cast_assoc`, so it only materialises the untouched ones.
  const admitPipe = refAdmissionPipe(agg, ctx);
  const insertPipeline = `${aggModule}Changeset.base_changeset(attrs)${kindStamp}${insertStamps}${insertPutAssoc}${admitPipe}
    |> RepoRecords.insert()${evict}`;
  // F-018 — a claim-valued stamp into a NOT NULL column must refuse a principal
  // whose claim is absent, rather than cast nil and let Postgres raise.  Elixir
  // has no exception idiom here: the repository already speaks in tuples, so the
  // refusal is `{:error, {:forbidden, detail}}` and the controller answers it
  // with a 403 problem document (the arm is emitted alongside, in
  // `find-controller.ts` — without it the tuple falls through the `case` and
  // raises, turning the refusal back into the 500 it replaces).
  const claimGuardLines = requiredClaimStamps(agg, "create").flatMap((stamp) => [
    `    if current_user == nil or is_nil(current_user.${snake(stamp.claim)}) or current_user.${snake(stamp.claim)} == "" do`,
    `      {:error, {:forbidden, ${JSON.stringify(missingClaimMessage(stamp))}}}`,
    "    else",
  ]);
  // One `end` per guard: each stamp opens its own `if … do … else`, so two
  // claim-valued stamps (say `createdBy := currentUser.id` from a capability
  // and `ownerRole := currentUser.role` from the context) nest two blocks — a
  // single `end` left the module uncompilable (`missing terminator: end`),
  // caught by the `stamps-principal` corpus fixture on the behavioural leg.
  const claimGuardEnd = requiredClaimStamps(agg, "create").map(() => "    end");

  const insertBody = preload
    ? `case ${insertPipeline} do
      {:ok, record} -> {:ok, record${preload}}
      error -> error
    end`
    : insertPipeline;
  // The update path preloads the existing reference-collection AND relational
  // containment associations before `base_changeset` so `cast_assoc` /
  // `put_assoc` can replace them cleanly (`cast_assoc` on an unloaded assoc
  // raises; `on_replace: :delete` needs the prior rows to diff against).
  const updatePreloadRels = [...(refColls ? preloadList(agg) : []), ...containmentRels];
  const updatePreload =
    updatePreloadRels.length > 0
      ? ` |> RepoRecords.preload([${updatePreloadRels.join(", ")}])`
      : "";
  const refHelpers = refColls
    ? `\n${refCollRepoHelpers(appModule, {
        local: hasLocalRefColls(agg, pool),
        foreign: foreignRefCollFields(agg, pool).length > 0,
      })}\n`
    : "";
  // `import Ecto.Query` is required for `from(...)` — needed when there's a
  // custom find OR a capability filter (which turns `list`/`find_by_id` into
  // `from(...)` reads) OR a reference collection (id-list resolution).  Omit it
  // otherwise to keep plain repositories byte-identical to before.
  // The auto-`findAll` is paged-by-default (M-T2.6): its IR return type is the
  // `paged` wire envelope, so `list` mirrors an explicit `find … paged` — it
  // threads `page`/`page_size`/`sort`/`dir`, applies `limit`/`offset` + a
  // whitelisted `order_by`, and returns `%{items, page, pageSize, total,
  // totalPages}` instead of a bare list.  (The base-reader polymorphic `list`
  // pages over the whole hierarchy; see base-reader.ts.)
  const allFind = repo?.finds?.find((f) => f.name === "all");
  const listPaged = allFind ? !!pagedReturn(allFind.returnType) : false;
  // The LIST read's effective predicate.  A DECLARED `find all(): X[] where
  // <pred>` is not a custom find (`customFindsOf` drops `all` — `list` IS its
  // read), so its `where` must be AND-ed in here or the list silently returns
  // every row.  Its `ignoring` stance becomes the read's `skip_filters:`
  // exactly as a named find's does (`renderFindFn`); the TPH `kind`
  // discriminator lives in `base_query/0` and is never bypassable.
  const listPrincipal = listUsesPrincipal(agg, allFind);
  const allBypass = hasIgnoring(allFind);
  const allWhere = allFind?.filter
    ? renderExpr(allFind.filter, { thisName: "record", contextModule, filterArgs: true, pool })
    : null;
  const listOpts = readOpts({
    principal: listPrincipal ? "current_user" : undefined,
    bypass: allBypass
      ? { bypassAll: allFind?.bypassAll, bypassCaps: allFind?.bypassCaps }
      : undefined,
  });
  const ectoImport = `
  import Ecto.Query`;
  // The threaded actor parameter (principal filters only).
  const actorParam = principal ? "current_user \\\\ nil" : "";
  // The LIST head threads the actor when its read references the principal —
  // a principal capability filter OR a declared `all` predicate reading
  // `currentUser`.  The arity is kept whenever it is threaded (callers pass the
  // actor positionally); only the NAME underscores when an `ignoring` bypass
  // dropped every principal reference from the body (`--warnings-as-errors`).
  const listActorParam = `current_user \\\\ nil`;
  const listHead = listPrincipal ? `def list(${listActorParam}) do` : "def list do";
  const listSpec = listPrincipal
    ? `@spec list(map() | nil) :: {:ok, [${aggModule}.t()]} | {:error, term()}`
    : `@spec list() :: {:ok, [${aggModule}.t()]} | {:error, term()}`;
  // `list`: bare `RepoRecords.all(<Agg>)` unless a capability filter (or a declared
  // `all` predicate) scopes it.
  // `Repo.preload/2` accepts the whole list, so the value-collection has_many
  // and reference-collection many_to_many associations come back loaded (and
  // ordinal-ordered, for value collections) in one round-trip.
  const listQuery = allWhere ? `from(record in ${baseQuery}, where: ${allWhere})` : baseQuery;
  const listBody = `${listQuery} |> RepoRecords.all(${listOpts})${preload}`;
  // The paged `list` block (whole spec + def).
  const listSortArms = sortableFields(agg)
    .filter((wf) => wf !== "id")
    .map((wf) => `        "${wf}" -> :${N.prop(wf)}`)
    .join("\n");
  const listPagedArgs = [
    `page \\\\ ${PAGED_DEFAULT_PAGE}`,
    `page_size \\\\ ${PAGED_DEFAULT_PAGE_SIZE}`,
    `sort \\\\ "id"`,
    `dir \\\\ "asc"`,
    ...(listPrincipal ? [listActorParam] : []),
  ].join(", ");
  const listBlock = listPaged
    ? `  @spec list(pos_integer(), pos_integer(), String.t(), String.t()${listPrincipal ? ", map() | nil" : ""}) :: {:ok, map()} | {:error, term()}
  def list(${listPagedArgs}) do
    query = ${listQuery}
    total = Repo.aggregate(query, :count${listOpts ? `, ${listOpts}` : ""})
    offset = (page - 1) * page_size

    __sort_field =
      case sort do
${listSortArms}${listSortArms ? "\n" : ""}        _ -> :id
      end

    __direction = if dir == "desc", do: :desc, else: :asc

${exClientSortLines(agg)}
    items =
      query
      |> ${exClientOrderBy(agg)}
      |> limit(^page_size)
      |> offset(^offset)
      |> RepoRecords.all(${listOpts})${preload}

    {:ok,
     %{
       items: items,
       page: page,
       pageSize: page_size,
       total: total,
       totalPages: if(page_size > 0, do: ceil(total / page_size), else: 0)
     }}
  end`
    : `  ${listSpec}
  ${listHead}
    {:ok, ${listBody}}
  end`;
  const findByIdHead = principal
    ? `def find_by_id(id, ${actorParam}) when is_binary(id) do`
    : "def find_by_id(id) when is_binary(id) do";
  const findByIdSpec = principal
    ? `@spec find_by_id(binary(), map() | nil) :: {:ok, ${aggModule}.t()} | {:error, :not_found}`
    : `@spec find_by_id(binary()) :: {:ok, ${aggModule}.t()} | {:error, :not_found}`;
  // `find_by_id`: `Repo.get` can't carry the capability `where`, so a scoped
  // read becomes a `from(... where: id and cap) |> RepoRecords.one()` (a soft-deleted
  // / out-of-scope row then reads as `:not_found`, matching every other backend).
  const findByIdBody = `case RepoRecords.one(from(record in ${baseQuery}, where: record.id == ^id)${actorOpts ? `, ${actorOpts}` : ""}) do`;
  // Preload the reference-collection relationships on the loaded row so the
  // serializer projects them to id arrays.
  const findByIdHit = preload ? `record -> {:ok, record${preload}}` : "record -> {:ok, record}";

  // Optimistic concurrency (`versioned` capability, D-VERSIONED).  The update
  // takes the client's EXPECTED version (the controller parsed it from the
  // If-Match header) as a trailing `expected_version \\ nil` param and overrides
  // the loaded struct's `:version` with it BEFORE building the changeset — so
  // `optimistic_lock` (in `update_changeset`) guards the write on the value the
  // client last saw (think-time CAS).  Absent → the loaded row's own version
  // (write-time CAS).  A stale write RAISES `Ecto.StaleEntryError` (not a
  // changeset error), rescued here into `{:error, :conflict}` (→ 409 at the
  // controller).  A non-versioned aggregate keeps the plain `base_changeset`
  // update (byte-identical).
  const versioned = savesLockVersion(agg);
  const versionedParam = versioned ? ", expected_version \\\\ nil" : "";
  const versionOverride = versioned
    ? `    record = %{record | ${ROW_VERSION_COLUMN}: expected_version || record.${ROW_VERSION_COLUMN}}\n\n`
    : "";
  // The generic PATCH routes through `update_changeset` whenever the aggregate
  // needs one (containment owner, update-excluded field, or versioned) — that
  // changeset drops contained-part casts + immutable/token columns, so a PATCH
  // can't bulk-replace containment or rewrite server-owned state.  Otherwise it
  // reuses `base_changeset` (byte-identical — strict additivity).
  const updateChangesetFn = aggregateNeedsUpdateChangeset(agg, ctx, sys)
    ? "update_changeset"
    : "base_changeset";
  const updateRescue = versioned
    ? "\n  rescue\n    Ecto.StaleEntryError -> {:error, :conflict}"
    : "";
  // M-T6.27: the named-operation seam gets the SAME stale-write rescue the
  // generic update has — the op changeset now carries `optimistic_lock(:version)`
  // (context-emit / operation-returns-emit / document-emit), so a raced op write
  // raises `Ecto.StaleEntryError` here and must answer 409, not crash.
  const persistChangeRescue = "\n  rescue\n    Ecto.StaleEntryError -> {:error, :conflict}";
  // `optimistic_lock/2` defers its increment into `prepare_changes`, and Ecto
  // decides whether to run the UPDATE at all *before* the prepare hooks fire
  // (`Ecto.Repo.Schema.do_update`: `if changeset.changes != %{} or force?`).  So
  // a changeset whose USER changes are empty — an operation that only `emit`s,
  // a PATCH whose attrs all equal the stored values — short-circuits to
  // `{:ok, struct}` with no SQL, and the version silently never advances: the
  // exact wire regression RS-14's plain bump was introduced to fix, reopened by
  // the switch to `optimistic_lock` because no fixture had an assignment-free
  // write until `lifecycle-guard`'s `release()`.  The other four backends always
  // issue the guarded UPDATE, so the row read back diverged on Elixir alone
  // (`GET /api/crates` → `version` 1 vs the golden's 2).  `force: true` makes
  // Ecto run prepare, after which the lock's own `%{version: n + 1}` change
  // clears its inner non-empty check.  Versioned aggregates only — without a
  // lock there is no change for `force` to carry, so the non-versioned emission
  // stays byte-identical.
  //
  // A save-time precondition's guard runs from `prepare_changes`, which Ecto
  // skips for a changeset with no changes unless the write is forced, so a
  // guarded aggregate forces the write the same way.
  const guardsUpdate = guardsWrite(agg, "update");
  const updateForce = versioned || guardsUpdate ? ", force: true" : "";
  /** Same option in the PIPED spelling (`|> RepoRecords.update(force: true)`), where
   *  the changeset arrives through the pipe and the opts are the only arg. */
  const updateForceArg = versioned || guardsUpdate ? "force: true" : "";
  // The guard reads the writer's values before the persist-time stamps run, so
  // it sits ahead of them in the pipe.
  const updateGuard = guardsUpdate ? "\n    |> guard_update()" : "";
  const updateErrTail = versioned ? "Ecto.Changeset.t() | :conflict" : "Ecto.Changeset.t()";
  const updateSpecArgTail = `${hasStamps && stampPrincipal ? ", map() | nil" : ""}${versioned ? ", integer() | nil" : ""}`;
  // RS-18 — the generic update runs a changeset, not the synthesized `operation
  // update(...)` body, so its provenanced write sites must be re-captured here
  // or the row keeps the PREVIOUS write's lineage.  When the aggregate has one,
  // the pipe forks: build the changeset, stamp the lineages onto it, then save +
  // flush the history in ONE transaction (the same shape the named-op persist
  // tail uses), pushing the traces only after `Repo.update/1` succeeds so a
  // rejected changeset leaves no orphaned buffer entry.
  const capturesProv = updateCapturesProvenance(agg);
  const updateProvHelper = capturesProv ? renderUpdateProvenanceCapture(agg, contextModule) : "";
  const updateBody = capturesProv
    ? `${versionOverride}    {changeset, lineages} =
      record${updatePreload}
      |> ${aggModule}Changeset.${updateChangesetFn}(attrs)${updateGuard.replace(/\n {4}/g, "\n      ")}${updateStamps}${updatePutAssoc}${admitPipe.replace(/\n {4}/g, "\n      ")}
      |> __capture_provenance()

    Repo.transaction(fn ->
      case RepoRecords.update(changeset${updateForce}) do
        {:ok, saved} ->
          Enum.each(lineages, &${appModule}.Provenance.record/1)
          ${appModule}.Provenance.flush(Repo)
          saved

        {:error, reason} ->
          Repo.rollback(reason)
      end
    end)${evict}${updateRescue}`
    : `${versionOverride}    record${updatePreload}
    |> ${aggModule}Changeset.${updateChangesetFn}(attrs)${updateGuard}${updateStamps}${updatePutAssoc}${admitPipe}
    |> RepoRecords.update(${updateForceArg})${evict}${updateRescue}`;

  // The CRUD `delete/1` repository fn is emitted only when the aggregate exposes
  // a REST delete surface (a reachable `destroy`).  Without it the function was
  // dead code: no route, no context delegate, no LiveView seam reached it (audit
  // `generated-code-ddd-review-2026-07.md`: the dead hard-`Repo.delete`).  Gated
  // on the SAME `emitsRestDelete` predicate the router / controller / context use.
  // The `destroy_<agg>!` LiveView `DestroyForm` seam is a separate `Repo.delete!`
  // on the context module (its own `hasDestroy` gate), so it is unaffected.
  const guardsDelete = guardsWrite(agg, "delete");
  const deleteCall = guardsDelete
    ? "record\n    |> guard_delete()\n    |> Repo.delete()"
    : "Repo.delete(record)";
  const deleteBlock = emitsRestDelete(agg)
    ? `
  @spec delete(${aggModule}.t()) :: {:ok, ${aggModule}.t()} | {:error, Ecto.Changeset.t()}
  def delete(%${aggModule}{} = record) do
    ${deleteCall}${evict}
  end

`
    : "\n";

  return withRecordsAlias(
    appModule,
    `# Auto-generated.
defmodule ${repoMod} do
  @moduledoc false${ectoImport}
  alias ${appModule}.Repo

${listBlock}

  ${findByIdSpec}
  ${findByIdHead}
    ${findByIdBody}
      nil -> {:error, :not_found}
      ${findByIdHit}
    end
  end
${
  // Emitted only when the aggregate's write scope narrows its read scope (the
  // facade/controller dispatch here only then).  The load starts from
  // `base_query/0` (the discriminator) and swaps the read restrictions for the
  // write scope: `skip_filters: :all`.
  writeScope
    ? `
  @doc "Command-load path (authorization): scope the by-id load to the WRITE scope; a readable-but-not-writable (or missing) row reads as :not_found → 404."
  @spec find_by_id_for_write(binary(), map() | nil) :: {:ok, ${aggModule}.t()} | {:error, :not_found}
  def find_by_id_for_write(id, current_user \\\\ nil) when is_binary(id) do
    case RepoRecords.one(from(record in ${baseQuery}, where: record.id == ^id and (${writeScope})), current_user: current_user, skip_filters: :all) do
      nil -> {:error, :not_found}
      ${findByIdHit}
    end
  end
`
    : ""
}

  @spec insert(map()${hasStamps && stampPrincipal ? ", map() | nil" : ""}) :: {:ok, ${aggModule}.t()} | {:error, Ecto.Changeset.t()${claimGuardLines.length > 0 ? " | {:forbidden, String.t()}" : ""}}
  def insert(attrs${stampActorParam}) when is_map(attrs) do
${declaredCreateParamNames(agg) !== undefined ? `    attrs = ${aggModule}Changeset.take_create_attrs(attrs)\n` : ""}${claimGuardLines.length > 0 ? `${claimGuardLines.join("\n")}\n  ` : "  "}  ${insertBody}
${claimGuardEnd.join("\n")}${claimGuardEnd.length > 0 ? "\n" : ""}  end

  @spec update(${aggModule}.t(), map()${updateSpecArgTail}) :: {:ok, ${aggModule}.t()} | {:error, ${updateErrTail}}
  def update(%${aggModule}{} = record, attrs${updateStampActorParam}${versionedParam}) when is_map(attrs) do
${updateBody}
  end
${updateProvHelper}${deleteBlock}  @doc "Persist a pre-built changeset (the named-operation seam)."
  @spec persist_change(Ecto.Changeset.t()) ::
          {:ok, ${aggModule}.t()} | {:error, Ecto.Changeset.t()${versioned ? " | :conflict" : ""}}
  def persist_change(%Ecto.Changeset{data: %${aggModule}{}} = changeset) do
${
  admitPipe
    ? `    changeset${updateGuard}${admitPipe}${refConstraintPipe(agg, ctx)}\n    |> RepoRecords.update(${updateForceArg})${evict}`
    : guardsUpdate
      ? `    changeset\n    |> guard_update()\n    |> RepoRecords.update(${updateForceArg})${evict}`
      : `    RepoRecords.update(changeset${updateForce})${evict}`
}${versioned ? persistChangeRescue : ""}
  end${renderSaveGuards(agg, aggModule, appModule)}${refAdmissionHelpers(appModule, ctxModule, agg, ctx)}${findBlock}${refHelpers || "\n"}end
`,
  );
}

/** One custom-find function — a parameterised Ecto query under the
 *  `record` Ecto binding, returning `{:ok, _}` shaped per the find's
 *  declared return type.  Shares the retrieval shape from
 *  `retrieval-emit.ts` (`filterArgs` → `^pin` syntax, enum
 *  strings).  Convention-finds without a `where` clause
 *  (params match aggregate property names; e.g. `byCustomer(customerId)`)
 *  fall through to a per-param `record.<param> == ^<param>` predicate
 *  generated here, matching the source-level convention spelled out in
 *  examples/sales.ddd. */
function renderFindFn(
  f: FindIR,
  agg: AggregateIR,
  aggModule: string,
  contextModule: string,
  principal: boolean,
  preload: string,
  /** The context's aggregates — resolves an `exists` quantifier in the find. */
  pool: readonly AggregateIR[] = [],
): string {
  // The find starts from `base_query/0`; `Repo.prepare_query/3` applies the
  // bypassable restrictions, minus the ones this find's `ignoring` names
  // (`skip_filters:`), with the actor passed explicitly when it has one.
  const baseQuery = `${aggModule}.base_query()`;
  const opts = readOpts({
    principal: principal ? "current_user" : undefined,
    bypass: { bypassAll: f.bypassAll, bypassCaps: f.bypassCaps },
  });
  const fetchArgs = opts ? `query, ${opts}` : "query";
  const fnName = N.op(f.name);
  const argNames = f.params.map((p) => N.binding(p.name));
  // A `paged` find (`find recent(): Order paged`) returns the cross-backend
  // paged WIRE ENVELOPE — `%{items, page, page_size, total, total_pages}` — not a
  // bare list.  It threads `page` / `page_size` (1-based, with the shared
  // defaults) into the function, applies `limit`/`offset` to the Ecto query, and
  // runs a separate `Repo.aggregate(:count)` for `total`.  The atom keys
  // serialise (Jason) to the canonical camelCase JSON keys at the controller.
  const paged = pagedReturn(f.returnType);
  const pageArgs = paged
    ? [
        `page \\\\ ${PAGED_DEFAULT_PAGE}`,
        `page_size \\\\ ${PAGED_DEFAULT_PAGE_SIZE}`,
        `sort \\\\ "id"`,
        `dir \\\\ "asc"`,
      ]
    : [];
  // A principal-filtered aggregate threads the request actor into the find too:
  // it rides the read's `current_user:` option, so the head always reads it.
  // A nil actor falls back to the ambient principal (`Repo.default_options/1`).
  //
  // The find's OWN parameters are derived from the body: a declared parameter
  // the predicate never reads (`find byLabel(final: bool, label: string) …
  // where this.label == label` — the wire still carries `?final=`) is bound
  // and unread, the identical warning.  The arity stays (the controller passes
  // every declared parameter positionally); only the unread NAME underscores.
  const headFor = (body: string): string =>
    [
      ...argNames.map((n) => (new RegExp(`\\b${n}\\b`).test(body) ? n : `_${n}`)),
      ...pageArgs,
      ...(principal ? [`current_user \\\\ nil`] : []),
    ].join(", ");
  const single = isSingleReturn(f.returnType);

  const renderCtx: RenderCtx = {
    thisName: "record",
    contextModule,
    // Params bind via Ecto pin syntax (`^needle`) inside the `from
    // ... where: ...` macro.  See render-expr.ts:filterArgs.
    filterArgs: true,
    pool,
  };

  const fetchCallEarly = isSingleReturn(f.returnType)
    ? `RepoRecords.one(${fetchArgs})`
    : `RepoRecords.all(${fetchArgs})`;
  const specTailEarly = isSingleReturn(f.returnType)
    ? `{:ok, ${aggModule}.t() | nil} | {:error, term()}`
    : `{:ok, [${aggModule}.t()]} | {:error, term()}`;
  const specArgsEarly = [...argNames.map(() => "term()"), ...(principal ? ["map() | nil"] : [])];

  // `this.<refColl>.contains(arg)` over a reference collection → a join-table
  // query against the `many_to_many` relationship.  The orphan `Enum.member?` shape the
  // shared renderer produces would query a phantom array column — this joins the
  // real join table instead.  The argument is the find's single id parameter.
  const containsField = containsRefCollField(f.filter, agg);
  if (containsField) {
    const rel = N.prop(containsField);
    const arg = argNames[0] ?? "nil";
    const where = `join_row.id == ^${arg}`;
    const spec = `  @spec ${fnName}(${specArgsEarly.join(", ")}) :: ${specTailEarly}`;
    return `${spec}
  def ${fnName}(${headFor(where)}) do
    query =
      from(record in ${baseQuery},
        join: join_row in assoc(record, :${rel}),
        where: ${where},
        distinct: true
      )

    {:ok, ${fetchCallEarly}${preload}}
  end`;
  }

  let whereExpr: string;
  if (f.filter) {
    whereExpr = renderExpr(f.filter, renderCtx);
  } else {
    // Convention-finds: per-param `record.<name> == ^<name>` predicate,
    // joined with `and`.  Matches the source-level convention (see
    // examples/sales.ddd's `find byCustomer(customerId: Customer id)`).
    whereExpr = f.params
      .map((p) => `record.${N.prop(p.name)} == ^${N.binding(p.name)}`)
      .join(" and ");
  }
  // A first-match read (`takeFirst`) may match many rows; `Repo.one` raises
  // on a second, so it takes the first in id order.
  const firstMatchOrder = singleReadOrder(f);
  const firstMatch = firstMatchOrder
    ? `from(record in query, order_by: [${firstMatchOrder.map((t) => `${t.direction}: record.${N.prop(t.field)}`).join(", ")}], limit: 1)`
    : undefined;
  const fetchCall =
    (single
      ? firstMatch
        ? `RepoRecords.one(${[firstMatch, opts].filter(Boolean).join(", ")})`
        : `RepoRecords.one(${fetchArgs})`
      : `RepoRecords.all(${fetchArgs})`) + preload;
  const specTail = paged
    ? `{:ok, map()} | {:error, term()}`
    : single
      ? `{:ok, ${aggModule}.t() | nil} | {:error, term()}`
      : `{:ok, [${aggModule}.t()]} | {:error, term()}`;
  const specArgs = [
    ...argNames.map(() => "term()"),
    ...(paged ? ["pos_integer()", "pos_integer()", "String.t()", "String.t()"] : []),
    ...(principal ? ["map() | nil"] : []),
  ];
  const spec = `  @spec ${fnName}(${specArgs.join(", ")}) :: ${specTail}`;
  // A find with neither a `where` clause nor convention params (e.g. an
  // unfiltered `find recent(): Order`) has an empty predicate — emit a bare
  // `from(record in Mod)` rather than `where: ` (which is invalid Elixir).
  const query = whereExpr ? `from(record in ${baseQuery}, where: ${whereExpr})` : baseQuery;

  if (paged) {
    // Paged WIRE ENVELOPE: count the unpaged query for `total`, then re-run it
    // with `limit`/`offset` for the page slice.  `total_pages` ceil-divides.
    // Keys are atoms so the controller serialises them to the canonical
    // `items/page/pageSize/total/totalPages` JSON (camelCase) every other
    // backend emits.
    // Server-side sort (M-T2.6): map the whitelisted wire key to its schema
    // field atom (unknown → `:id`, the stable default order) and order the page
    // query with a dynamic `field/2`; `__sort_field` can only be a whitelisted atom,
    // so the dynamic column is injection-safe.
    const sortArms = sortableFields(agg)
      .filter((wf) => wf !== "id")
      .map((wf) => `        "${wf}" -> :${N.prop(wf)}`)
      .join("\n");
    // An unwhitelisted `sort` (the route's `""` default) takes the read's
    // declared order (`defaultSortOrder`).
    const codePoint = codePointSortFields(agg.fields);
    const declaredOrder = defaultSortOrder(f.defaultSort)
      ?.map((t) =>
        codePoint.has(t.field)
          ? `${t.direction}: dynamic([record], fragment("? COLLATE \\"C\\"", record.${N.prop(t.field)}))`
          : `${t.direction}: :${N.prop(t.field)}`,
      )
      .join(", ");
    return `${spec}
  def ${fnName}(${headFor(query)}) do
    query = ${query}
    total = Repo.aggregate(query, :count${opts ? `, ${opts}` : ""})
    offset = (page - 1) * page_size

    __sort_field =
      case sort do
${sortArms}${sortArms ? "\n" : ""}        _ -> ${declaredOrder ? "nil" : ":id"}
      end

    __direction = if dir == "desc", do: :desc, else: :asc
${
  declaredOrder
    ? `
${exClientSortLines(agg, true)}
    order =
      if __sort_field, do: [{__direction, __sort_by}, ${exTieBreak()}], else: [${declaredOrder}]
`
    : exClientSortLines(agg)
}
    items =
      query
      |> ${declaredOrder ? "order_by(^order)" : exClientOrderBy(agg)}
      |> limit(^page_size)
      |> offset(^offset)
      |> RepoRecords.all(${opts})${preload}

    {:ok,
     %{
       items: items,
       page: page,
       pageSize: page_size,
       total: total,
       totalPages: if(page_size > 0, do: ceil(total / page_size), else: 0)
     }}
  end`;
  }

  // A natural-key `getBy` answers the find-absence 404 (`{:error,
  // :not_found}`, the term the by-id read answers), never `{:ok, nil}`.
  if (findRaisesNotFound(f)) {
    return `  @spec ${fnName}(${specArgs.join(", ")}) :: {:ok, ${aggModule}.t()} | {:error, :not_found}
  def ${fnName}(${headFor(query)}) do
    query = ${query}

    case ${fetchCall} do
      nil -> {:error, :not_found}
      found -> {:ok, found}
    end
  end`;
  }

  return `${spec}
  def ${fnName}(${headFor(query)}) do
    query = ${query}
    {:ok, ${fetchCall}}
  end`;
}

/** The `order_by` keyword terms a page sorted by the caller's `?sort=` key
 *  takes after that key (`clientSortTieBreak`): over the query binding
 *  (`asc: record.id`), or as atoms for a dynamic `order_by(^order)`. */
/** The text or enum columns of `agg` a `?sort=` key may name — they sort by
 *  code point like every other sort (`src/ir/plan/sort-order.ts`). */
function exCollatedSortColumns(agg: AggregateIR): string[] {
  const codePoint = codePointSortFields(agg.fields);
  return sortableFields(agg)
    .filter((wf) => wf !== "id" && codePoint.has(wf))
    .map((wf) => N.prop(wf));
}

/** The `__sort_by` binding a page sorted by the caller's whitelisted
 *  `__sort_field` orders by — a collated column through `COLLATE "C"` — or
 *  nothing when no sortable column collates (the `field/2` order stands).
 *  `always` binds it even then, for a dynamic `order` list. */
function exClientSortLines(agg: AggregateIR, always = false): string {
  const cols = exCollatedSortColumns(agg);
  if (cols.length === 0 && !always) return "";
  const plain = "dynamic([record], field(record, ^__sort_field))";
  const expr =
    cols.length === 0
      ? plain
      : `if __sort_field in [${cols.map((c) => `:${c}`).join(", ")}],
        do: dynamic([record], fragment("? COLLATE \\"C\\"", field(record, ^__sort_field))),
        else: ${plain}`;
  return `
    __sort_by =
      ${expr}
`;
}

/** The page query's `order_by` for the caller's `?sort=` key, then the
 *  tie-break. */
function exClientOrderBy(agg: AggregateIR): string {
  return exCollatedSortColumns(agg).length === 0
    ? `order_by([record], [{^__direction, field(record, ^__sort_field)}, ${exTieBreak("record")}])`
    : `order_by(^[{__direction, __sort_by}, ${exTieBreak()}])`;
}

function exTieBreak(binding?: string): string {
  return clientSortTieBreak()
    .map(
      (t) => `${t.direction}: ${binding ? `${binding}.${N.prop(t.field)}` : `:${N.prop(t.field)}`}`,
    )
    .join(", ");
}
