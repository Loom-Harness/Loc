// ---------------------------------------------------------------------------
// Entity history — the READ side of the `audited` command trail, Elixir /
// Phoenix (plain Ecto).  (docs/audit.md; the entry shape, the diff boundary and
// the masking rule are platform-neutral and live in
// `src/ir/util/audit-history.ts`, shared with the other four backends — so the
// wire bytes match `test/behavioral/wire-golden/audit-history.json` by
// CONSTRUCTION rather than by re-derivation here.)
//
// Three emitted pieces, mirroring the Hono / FastAPI ports one-for-one:
//
//   1. `lib/<app>/audit/history.ex` — the `<App>.Audit.History` module: the
//      `audit_records` query plus the two pure diff helpers.  Shape-only, so
//      one copy serves every audited aggregate in the project.
//   2. A per-aggregate `<agg>_audit_entry/1` mapper, emitted as a `defp` into
//      the aggregate's controller.  This is where `mask unless` composes in,
//      because the mapper is the only place a CALLER enters the picture: the
//      before/after snapshots were written server-side INSIDE the command's
//      transaction, with no caller to mask against, so they hold RAW values for
//      every field the wire DTO had.
//   3. The controller's `history` action — the three guards, in order.
//
// A masked field's change entry is DROPPED, never emitted-and-redacted.  A
// redacted-but-present entry still discloses THAT the field changed, when, and
// by whom; "the admin changed `salary` on the 3rd" is the leak, not just the
// number.  Fail-closed on a nil principal, exactly like the redacting
// `serialize/1` in `wire-serialize.ts` — and against the SAME ambient principal
// (`Process.get(:current_principal)`, stashed by the Auth plug), so the two
// masking passes can never disagree about who the caller is.
// ---------------------------------------------------------------------------

import { findLadder, ladderPredicates } from "../../../ir/plan/gate-ladder.js";
import type {
  AggregateIR,
  BoundedContextIR,
  EnrichedAggregateIR,
  FindIR,
  PayloadIR,
} from "../../../ir/types/loom-ir.js";
import { exprUsesCurrentUser } from "../../../ir/types/loom-ir.js";
import {
  historyDiffFields,
  maskedHistoryFields,
  unmaskedHistoryFields,
} from "../../../ir/util/audit-history.js";
import { snake, upperFirst } from "../../../util/naming.js";
import { ELIXIR_RUNTIME as RT } from "../../_symbols/plan.js";
import { type RenderCtx, renderExpr } from "../render-expr.js";
import { denialOverrides, denialResponse } from "./denial.js";
import { effectiveGate } from "./gate.js";
import { hostAreaFile } from "../layout.js";

/** Path of the shared shape module inside the generated project. */
export function vanillaHistoryModulePath(appName: string): string {
  return hostAreaFile(appName, "audit", "history.ex");
}

/** Name of the per-aggregate row → wire-entry mapper emitted into the
 *  controller (a `defp`, so it never widens the controller's public surface). */
export function vanillaHistoryMapperName(agg: AggregateIR): string {
  return `${snake(agg.name)}_audit_entry`;
}

/** True when this aggregate's `principalSource: "param"` mapper takes the
 *  trailing `current_user` argument — i.e. it has at least one `mask unless`
 *  field to test it against.  Exposed so the LiveView caller emits the matching
 *  arity: an unused parameter is a `--warnings-as-errors` failure, and a
 *  missing one is an UndefinedFunctionError. */
export function vanillaHistoryMapperTakesPrincipal(
  payloads: readonly PayloadIR[],
  agg: AggregateIR,
): boolean {
  return maskedHistoryFields(payloads, agg as EnrichedAggregateIR).length > 0;
}

/** The repository's enrichment-derived history find, when this aggregate serves
 *  one.  Read off `RepositoryIR.historyFind` rather than re-deriving "is this
 *  audited" — the derived find carries the gate and the `ignoring` stance
 *  enrichment resolved, and re-deriving them here is how the read surface drifts
 *  away from the entity read it replays. */
export function vanillaHistoryFind(ctx: BoundedContextIR, agg: AggregateIR): FindIR | undefined {
  return (ctx.repositories ?? []).find((r) => r.aggregateName === agg.name)?.historyFind;
}

/** True when any served context serves a history read — gates the shared
 *  module's emission. */
export function contextsServeHistory(contexts: readonly BoundedContextIR[]): boolean {
  return contexts.some((c) => (c.repositories ?? []).some((r) => r.historyFind !== undefined));
}

/** `<App>.Audit.History` — the query + the two pure helpers.  Carries no
 *  aggregate knowledge, so one copy serves every audited aggregate. */
export function renderVanillaAuditHistoryModule(appModule: string): string {
  return `# Auto-generated.
defmodule ${appModule}.Audit.History do
  @moduledoc """
  Entity history — the read side of the \`audited\` command trail.

  One entry per SUCCESSFUL command (a failed command's transaction rolls back,
  taking its audit row with it), so this answers "what changed", not "who
  tried".  The per-entry \`changes\` list is derived from the row's two snapshots
  at READ time and never stored — a stored diff is a cache with no invalidation
  story, and the snapshots already contain everything it would say.
  """
  import Ecto.Query

  alias ${appModule}.Audit.Record

  @doc """
  Every audit row for one entity, oldest first — a timeline reads forwards, and
  \`at\` plus the \`(target_type, target_id)\` index make it the natural scan order.

  The \`audit_id\` tiebreak keeps the order total: \`at\` is stored at the
  millisecond, so two commands on the same entity inside one millisecond tie on
  \`at\` alone and the row order would be whatever the planner felt like.
  \`audit_id\` is a UUIDv7 — time-ordered by construction — so it breaks the tie
  in commit order rather than arbitrarily.
  """
  @spec for_target(module(), String.t(), String.t()) :: [Record.t()]
  def for_target(repo, target_type, target_id) do
    query =
      from(r in Record,
        where: r.target_type == ^target_type and r.target_id == ^target_id,
        order_by: [asc: r.at, asc: r.audit_id]
      )

    repo.all(query)
  end

  @doc """
  Read one key out of a snapshot.  A missing key and an explicit null are the
  same thing here — a \`create\` row has no \`before\` object at all, and its fields
  must read as \`nil\` rather than raise.

  The snapshot arrives as a plain map: \`before\`/\`after\` bind through the
  \`Audit.Json\` Ecto type over a \`jsonb\` column, so there is no decode step to
  perform and the absent lifecycle side is a real \`nil\`, never the string
  \`"null"\`.  (Every backend binds an object over that column; the column itself
  comes from one shared definition, \`auditTableShape\`.)  Reading it directly is
  also why the stored bytes are none of our business — Postgres normalizes jsonb
  on the way in, so only the derived \`changes\` output is a cross-backend
  contract.

  The snake_case fallback reads LEGACY rows only.  Every capture site now
  snapshots through one projection — \`Audit.Wire.wire/1\`, the aggregate's
  \`wireShape\` — so an audited \`operation\` writes the same camelCase keys an
  audited \`create\`/\`destroy\` does, and the same keys the other four backends
  write.  Before that, an \`operation\` dumped the Ecto struct
  (\`Map.from_struct\`, i.e. schema column names), so rows written by an older
  build of this app still carry snake_case keys; \`audit_records\` is append-only
  history and survives redeploys, so those rows are still read here.  Both
  spellings stay consistent WITHIN a row — both sides of one entry always come
  from the same projection — so falling back cannot invent a change; it only
  stops a multi-word field from vanishing from the timeline of a pre-existing
  operation entry.
  """
  @spec snapshot_value(term(), String.t()) :: term()
  def snapshot_value(snapshot, key) when is_map(snapshot) do
    case Map.fetch(snapshot, key) do
      {:ok, value} -> value
      :error -> Map.get(snapshot, Macro.underscore(key))
    end
  end

  def snapshot_value(_snapshot, _key), do: nil

  @doc """
  Did this key actually move between the two snapshots?

  Strict term comparison over the two loaded values, so a value object or
  a containment list compares by CONTENT rather than by identity — which is what
  a reader expects of "changed".  Strict (\`!==\`) so an integer never reads as
  equal to the same-valued float: a type change on the wire IS a change.
  """
  @spec value_changed?(term(), term()) :: boolean()
  def value_changed?(before_value, after_value), do: before_value !== after_value
end
`;
}

/** The `RenderCtx` a `mask unless` / `requires` predicate renders against —
 *  the same one `wire-serialize.ts` builds for the redacting `serialize/1`, so
 *  the history mask and the entity-read mask are literally the same rendered
 *  predicate. */
function predicateCtx(appModule: string, ctx: BoundedContextIR, agg: AggregateIR): RenderCtx {
  return {
    thisName: "record",
    contextModule: `${appModule}.${upperFirst(ctx.name)}`,
    agg: agg as EnrichedAggregateIR,
  };
}

/** The per-aggregate `row → entry` mapper.  Unmasked diff fields run through
 *  one `Enum.flat_map` over the key list (which preserves wire-shape order);
 *  each masked field appends through its own predicate guard, so a caller who
 *  fails the predicate sees no entry for it at all. */
export function renderVanillaHistoryMapper(
  appModule: string,
  ctx: BoundedContextIR,
  agg: AggregateIR,
  /** Where the mapper reads the principal its `mask unless` predicates test.
   *
   *  `"ambient"` (the controller) — `Process.get(:current_principal)`, stashed
   *  by the Auth plug in the HTTP request process.
   *
   *  `"param"` (the LiveView) — a trailing `current_user` ARGUMENT.  A LiveView
   *  is a separate socket process with its own `socket.assigns.current_user`,
   *  so the ambient read is `nil` there and every masked entry would drop for a
   *  caller entitled to see it.  Same reasoning (and same fix) as the context
   *  gates' explicit principal argument — see `context-emit.ts`'s header. */
  principalSource: "ambient" | "param" = "ambient",
): string {
  const unmasked = unmaskedHistoryFields(ctx.payloads, agg as EnrichedAggregateIR);
  const masked = maskedHistoryFields(ctx.payloads, agg as EnrichedAggregateIR);
  const history = `${appModule}.Audit.History`;
  const takesPrincipal = principalSource === "param" && masked.length > 0;
  const lines: string[] = [
    `  defp ${vanillaHistoryMapperName(agg)}(row${takesPrincipal ? ", current_user" : ""}) do`,
  ];
  if (unmasked.length > 0) {
    const keys = unmasked.map((f) => JSON.stringify(f.name)).join(", ");
    lines.push(
      `    changes =`,
      `      Enum.flat_map([${keys}], fn key ->`,
      `        before_value = ${history}.snapshot_value(row.before, key)`,
      `        after_value = ${history}.snapshot_value(row.after, key)`,
      ``,
      `        if ${history}.value_changed?(before_value, after_value) do`,
      `          [%{"field" => key, "before" => before_value, "after" => after_value}]`,
      `        else`,
      `          []`,
      `        end`,
      `      end)`,
      ``,
    );
  } else {
    lines.push(`    changes = []`, ``);
  }
  if (masked.length > 0 && !takesPrincipal) {
    // The ambient principal — the SAME one the redacting `serialize/1` masks
    // against, so history can never disclose a field the entity read hid.  An
    // unauthenticated caller has none, and every masked entry drops.
    lines.push(`    current_user = Process.get(:${RT.currentPrincipal})`, ``);
  }
  for (const f of masked) {
    const pred = renderExpr(f.maskUnless!, predicateCtx(appModule, ctx, agg));
    const key = JSON.stringify(f.name);
    lines.push(
      `    # \`${f.name}\`: \`mask unless\` — the change entry is DROPPED, not redacted.`,
      `    # A redacted-but-present entry would still disclose that it changed, when,`,
      `    # and by whom, which is the disclosure the mask exists to prevent.`,
      `    changes =`,
      `      if current_user != nil and (${pred}) do`,
      `        before_value = ${history}.snapshot_value(row.before, ${key})`,
      `        after_value = ${history}.snapshot_value(row.after, ${key})`,
      ``,
      `        if ${history}.value_changed?(before_value, after_value) do`,
      `          changes ++ [%{"field" => ${key}, "before" => before_value, "after" => after_value}]`,
      `        else`,
      `          changes`,
      `        end`,
      `      else`,
      `        changes`,
      `      end`,
      ``,
    );
  }
  lines.push(
    `    %{`,
    `      "auditId" => row.audit_id,`,
    `      "at" => row.at,`,
    `      "action" => row.action,`,
    `      "operationId" => row.operation_id,`,
    `      "actor" => row.actor,`,
    `      "correlationId" => row.correlation_id,`,
    `      "changes" => changes`,
    `    }`,
    `  end`,
  );
  return lines.join("\n");
}

/** `GET /<plural>/:id/history` — the per-entity audit trail (docs/audit.md).
 *
 *  Three guards, in order, mirroring the Hono / FastAPI ports exactly:
 *
 *    1. **The gate.** `historyFind.requires` is the aggregate's own list-read
 *       gate, copied at enrichment — so history is never easier to reach than
 *       the entity read it replays.  Fails → 403, BEFORE any query runs.
 *    2. **Entity reachability.** `audit_records` is machinery: it carries
 *       `target_type`/`target_id` and NO tenant column, so there is nothing on
 *       it for a capability query-filter to scope.  Scoping rides the ENTITY
 *       instead — `get_<agg>` already carries every capability predicate — so a
 *       row the caller cannot read 404s here, the same answer the entity read
 *       gives, and history discloses nothing about another tenant's rows, not
 *       even their existence.
 *    3. **The mask**, applied inside the mapper.
 *
 *  All three are needed: the gate alone leaks across tenants, reachability
 *  alone leaks masked fields to legitimate readers, and the mask alone leaves
 *  the endpoint open. */
export function renderVanillaHistoryAction(
  appModule: string,
  ctxModule: string,
  ctx: BoundedContextIR,
  agg: AggregateIR,
  find: FindIR,
  /** True when the aggregate's reads carry a principal capability filter — the
   *  `get_<agg>` seam then takes the actor as its trailing argument. */
  principal: boolean,
): string {
  const aggPascal = upperFirst(agg.name);
  const readGate = ladderPredicates(findLadder(find))[0];
  const gateUsesUser = !!readGate && exprUsesCurrentUser(readGate);
  // Bind `current_user` only when something reads it — an unused binding trips
  // `--warnings-as-errors`.
  const cuBind =
    principal || gateUsesUser ? "    current_user = Map.get(conn.assigns, :current_user)\n" : "";
  const getActor = principal ? ", current_user" : "";
  // (2) and (3) — the context's history reader.
  const inner = `    case ${ctxModule}.${vanillaHistoryReaderName(agg)}(id${getActor}) do
      {:ok, entries} ->
        json(conn, entries)

      {:error, :not_found} ->
        ProblemDetails.not_found_response(conn, "${aggPascal}", id)
    end`;
  const requiresGate = effectiveGate(readGate);
  if (!requiresGate) {
    return `  def history(conn, %{"id" => id}) do
${cuBind}${inner}
  end`;
  }
  const gate = renderExpr(requiresGate, predicateCtx(appModule, ctx, agg));
  // (1) — the gate short-circuits before the entity read, so a denied caller
  // cannot even probe for the row's existence.
  return `  def history(conn, %{"id" => id}) do
${cuBind}    if not (${gate}) do
      ${denialResponse(
        "forbidden",
        JSON.stringify(`Forbidden: find ${find.name}`),
        denialOverrides(ctx),
      )}
    else
${inner
  .split("\n")
  .map((l) => (l.length > 0 ? `  ${l}` : l))
  .join("\n")}
    end
  end`;
}

/** `<agg>_history` — the context function every history read calls: the
 *  derived route's controller action and a `queryHandler`'s
 *  `let h = Repo.history(id)` alike, so the trail has one implementation per
 *  aggregate. */
export function vanillaHistoryReaderName(agg: { name: string }): string {
  return `${snake(agg.name)}_history`;
}

/** The repository's history reader (`<Agg>Repository.history`), which the
 *  context fronts as `<agg>_history`.  Reachability rides the entity read:
 *  `find_by_id` carries every capability predicate (the `tenantOwned` floor
 *  included), so a row the caller cannot read answers `{:error, :not_found}` —
 *  `audit_records` has no tenant column of its own to scope.  The trail then
 *  maps through the per-caller mask.  The read gate is the caller's, ahead of
 *  this call. */
export function renderVanillaHistoryReader(
  appModule: string,
  agg: AggregateIR,
  principal: boolean,
): string {
  const aggPascal = upperFirst(agg.name);
  const actorParam = principal ? ", current_user \\\\ nil" : "";
  const actor = principal ? ", current_user" : "";
  return `  @doc "The audit trail of one ${aggPascal}, oldest first — \`{:error, :not_found}\` when the row is absent or outside the caller's scope."
  def history(id${actorParam}) do
    case find_by_id(id${actor}) do
      {:ok, _record} ->
        {:ok,
         Enum.map(
           ${appModule}.Audit.History.for_target(${appModule}.Repo, ${JSON.stringify(aggPascal)}, id),
           &${vanillaHistoryMapperName(agg)}/1
         )}

      {:error, :not_found} ->
        {:error, :not_found}
    end
  end`;
}

/** True when this aggregate's controller needs the history machinery — kept
 *  beside the emitters so the route registration and the controller body
 *  agree.  (`historyDiffFields` is the same emptiness guard `aggServesHistory`
 *  applies at enrichment; asserting it here too keeps a controller from ever
 *  emitting a mapper with nothing to diff.) */
export function aggregateServesHistoryRoute(ctx: BoundedContextIR, agg: AggregateIR): boolean {
  return (
    vanillaHistoryFind(ctx, agg) !== undefined &&
    historyDiffFields(ctx.payloads, agg as EnrichedAggregateIR).length > 0
  );
}
