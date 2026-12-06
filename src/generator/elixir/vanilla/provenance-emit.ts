// ---------------------------------------------------------------------------
// Vanilla provenance runtime — the Elixir counterpart of the Hono
// `domain/provenance.ts` SDK + the .NET `Domain/Common/ProvLineage.cs` +
// `provenance_records` history table.  Emitted only when the project declares
// at least one `provenanced` field on a `platform: elixir` deployable.
//
//   - `<App>.Provenance` — the per-process trace buffer (`record/1` push,
//     `drain/0` clear) + the transactional history flush (`flush/1`).  The BEAM
//     has no AsyncLocal, so the buffer rides the process dictionary, exactly
//     like `RequestContext` rides `Logger.metadata`.
//   - `<App>.Provenance.Json` — a pass-through Ecto type (any JSON-encodable
//     term ↔ a jsonb column) so a scalar `computed_value` (e.g. `128`) and a
//     list `inputs` both round-trip through the same jsonb column shape the
//     Hono/.NET lineages use.
//   - `<App>.Provenance.Record` — the append-only history schema, mirroring the
//     Hono `provenance_records` Drizzle table / the .NET `ProvenanceRecord` EF
//     entity column-for-column (governance stamps included).
//
// The DDL — the co-located `<field>_provenance` jsonb columns and the
// `provenance_records` table — is ordinary MigrationsIR, rendered by
// `elixir/migrations-emit.ts` with every other step.
//
// The per-write capture (the trace buffer push + the co-located column
// `put_change`) is wired by `operation-returns-emit.ts` / `context-emit.ts`;
// this module owns the shared runtime + history table.
// ---------------------------------------------------------------------------

import type { AggregateIR, BoundedContextIR, ExprIR, FieldIR } from "../../../ir/types/loom-ir.js";
import { type ProvStmt, stmtHasProv } from "../../../ir/util/prov-id.js";
import { snake } from "../../../util/naming.js";
import { renderPhoenixLogCall } from "../../_obs/render-phoenix.js";
import { collectLeaves, type ProvLeaf } from "../../_stmt/leaves.js";
import { ELIXIR_RUNTIME as RT } from "../../_symbols/plan.js";
import { type RenderCtx, renderExpr } from "../render-expr.js";
import {
  exLineageValue,
  exProvWireModule,
  exRecordInstantType,
  exRecordNow,
} from "./codec-spelling-ex.js";
import { hostFile, platformModule } from "../layout.js";

/** The provenanced fields declared on an aggregate (root fields only —
 *  named-operation write sites, which target root columns, are captured). */
export function provenancedFieldsOf(agg: AggregateIR): FieldIR[] {
  return agg.fields.filter((f) => f.provenanced);
}

/** True iff any aggregate in the given contexts declares a `provenanced`
 *  field — gates the whole runtime (helper module + capture). */
export function contextsHaveProvenanced(contexts: BoundedContextIR[]): boolean {
  return contexts.some((ctx) => ctx.aggregates.some((agg) => provenancedFieldsOf(agg).length > 0));
}

/** Snake-cased name of the co-located backing column for a provenanced field
 *  (`total` → `total_provenance`).  Shared by the schema, the op-body capture
 *  and the persist `put_change`, so all three agree with the column
 *  `withLineageColumns` (migrations-builder.ts) derives. */
export function provColumn(fieldName: string): string {
  return `${snake(fieldName)}_provenance`;
}

/** Emit the provenance runtime when any provenanced field exists.  No-op
 *  otherwise (keeps non-provenance projects byte-identical). */
export function emitVanillaProvenance(
  appName: string,
  appModule: string,
  contexts: BoundedContextIR[],
  out: Map<string, string>,
  /** The schema of the context whose fields the table records
   *  (`historySchemas`); a deployable writes one such table. */
  schema?: string,
): void {
  if (!contextsHaveProvenanced(contexts)) return;
  out.set(hostFile(appName, "provenance.ex"), renderProvenanceModule(appModule, schema));
}

/** `<App>.Provenance` + the nested `Json` type + `Record` schema. */
function renderProvenanceModule(appModule: string, schema: string | undefined): string {
  return `# Auto-generated.
${exProvWireModule(appModule)}
defmodule ${appModule}.Provenance.Json do
  @moduledoc """
  Pass-through Ecto type: any JSON-encodable term (scalar, list or map) ↔ a
  jsonb column.  Lets a provenanced \`computed_value\` (often a bare integer)
  and the \`inputs\` list share the one jsonb shape the Hono/.NET lineages use,
  without Ecto's built-in \`:map\` type rejecting non-map values.
  """
  use Ecto.Type

  @impl true
  def type, do: :map

  @impl true
  def cast(value), do: {:ok, value}

  @impl true
  def load(value), do: {:ok, value}

  @impl true
  def dump(value), do: {:ok, value}
end

defmodule ${appModule}.Provenance.Record do
  @moduledoc "Append-only history row — one per provenanced write."
  use Ecto.Schema

${schema !== undefined ? `  @schema_prefix ${JSON.stringify(schema)}\n` : ""}  @primary_key {:trace_id, :string, autogenerate: false}
  schema "provenance_records" do
    field :snapshot_id, :string
    field :target_type, :string
    field :field, :string
    field :inputs, ${appModule}.Provenance.Json
    field :computed_value, ${appModule}.Provenance.Json
    field :at, ${exRecordInstantType()}
    field :correlation_id, :string
    field :scope_id, :string
    field :actor_id, :string
    field :parent_id, :string
  end
end

defmodule ${appModule}.Provenance do
  @moduledoc """
  Provenance trace buffer + history flush (vanilla foundation).

  Every \`provenanced\` write-site pushes a lineage map onto a per-process
  buffer via \`record/1\`; the named-operation save drains it (\`flush/1\`) into
  the \`provenance_records\` table inside the aggregate's transaction, stamping
  each row with the ambient request-context ids.  The BEAM has no AsyncLocal,
  so the buffer rides the process dictionary (cleared on drain) — the same
  per-process discipline \`RequestContext\` uses for \`Logger.metadata\`.
  """
  alias ${appModule}.Provenance.Record
  alias ${platformModule(appModule, "RequestContext")}

  require Logger

  @buffer_key :${RT.provTraces}

  @doc "Push one lineage onto the per-process trace buffer; returns it unchanged."
  @spec record(map()) :: map()
  def record(lineage) do
    Process.put(@buffer_key, [lineage | Process.get(@buffer_key, [])])
    lineage
  end

  @doc "Drain + clear the per-process trace buffer (source order restored)."
  @spec drain() :: [map()]
  def drain do
    traces = @buffer_key |> Process.get([]) |> Enum.reverse()
    Process.delete(@buffer_key)
    traces
  end

  @doc """
  Insert every buffered trace into \`provenance_records\` via \`repo\`, stamping
  the ambient correlation / scope / actor / parent ids.  Call inside the save
  transaction so the history commits atomically with the aggregate.
  """
  @spec flush(module()) :: :ok
  def flush(repo), do: flush(repo, drain())

  @doc """
  Insert \`traces\` — lineages an in-memory operation step took off the buffer
  (\`drain/0\`) — the way \`flush/1\` inserts the buffered ones; the save that
  writes the row calls it inside its transaction.
  """
  @spec flush(module(), [map()]) :: :ok
  def flush(repo, traces) do
    now = ${exRecordNow()}

    rows =
      Enum.map(traces, fn lin ->
        %{
          trace_id: UUIDv7.generate(),
          snapshot_id: lin.snapshotId,
          target_type: lin.target.type,
          field: lin.target.field,
          inputs: lin.inputs,
          computed_value: lin.computedValue,
          at: now,
          correlation_id: RequestContext.correlation_id(),
          scope_id: RequestContext.scope_id(),
          actor_id: RequestContext.actor_id(),
          parent_id: RequestContext.parent_id()
        }
      end)

    if rows != [] do
      repo.insert_all(Record, rows)
      ${renderPhoenixLogCall("provenanceRecorded", [
        { name: "aggregate", valueExpr: "hd(rows).target_type" },
        { name: "count", valueExpr: "length(rows)" },
      ])}
    end

    :ok
  end
end
`;
}

/** The leaf inputs of a provenanced write's RHS — the `this`-props, params and
 *  let-bindings (and member chains rooted at them) that fed the value, each
 *  rendered to its current Elixir value.  The traversal and leaf-selection rule
 *  are the shared `collectLeaves` every backend uses (lambda bodies and variant
 *  bindings skipped, every other child slot visited), so a lineage records the
 *  same input paths here as on node / .NET / java / python. */
export function collectVanillaLeaves(e: ExprIR, rc: RenderCtx, out: ProvLeaf[] = []): ProvLeaf[] {
  return collectLeaves(e, (leaf) => renderExpr(leaf, rc), out);
}

// ---------------------------------------------------------------------------
// The CRUDISH-UPDATE capture (RS-18).
//
// The generic update route on this backend persists through
// `<Agg>Changeset.update_changeset/2` + `Repo.update/1` — deliberately, since
// that changeset is what makes the RS-26 present-key / default rules work.  The
// synthesized `operation update(...)` BODY therefore never executes, so the
// inline lineage capture `operation-returns-emit` emits for a NAMED op never
// runs on this path and a provenanced field kept the lineage of the PREVIOUS
// write (the M-T9.11 `corpus/provenance` divergence: `$.total_provenance.inputs`
// still reported `reprice`'s leaves after an `update` set `total` directly).
// node/python/java/dotnet all run the op body and re-capture.
//
// `docs/provenance.md` is explicit — "inline trace capture at EVERY provenanced
// write site" — so this re-captures the SAME write sites the op body declares,
// against the changeset's APPLIED changes rather than a threaded `record`
// struct.  `Ecto.Changeset.apply_changes/1` is the proposed row: for the crudish
// `<field> := <field>` shape the param and the cast column hold the same value,
// so `record.<column>` renders both the leaf input and the `computedValue`
// exactly as the op body would.
//
// The buffered lineages are pushed + flushed by the CALLER (`repository-emit`'s
// `update/2`), inside the save transaction and only on success — so a rejected
// changeset leaves no orphaned, undrained trace in the process buffer.
// ---------------------------------------------------------------------------

/** One renderable provenanced write site on the canonical `update`. */
interface UpdateProvSite {
  /** Aggregate field the write targets. */
  field: string;
  /** The instrumented `assign` statement (carries the rule snapshot). */
  stmt: ProvStmt;
}

/** Provenanced write sites on the canonical `update` operation whose RHS this
 *  seam can faithfully render off the applied changeset.  `with crudish`
 *  synthesises that operation; a hand-written `operation update` is skipped by
 *  `CRUD_RESERVED_NAMES` the same way, so both land here.
 *
 *  Every leaf must be a `param` or `this-prop` naming a real aggregate field —
 *  true for the crudish `<field> := <field>` shape — because the changeset
 *  carries COLUMNS, not the operation's local bindings.  One unrenderable site
 *  disqualifies the whole operation (returns `[]`, i.e. the pre-existing
 *  behaviour) rather than emitting a `record.<unbound>` KeyError. */
function renderableUpdateProvSites(agg: AggregateIR): UpdateProvSite[] {
  const op = (agg.operations ?? []).find((o) => o.name === "update");
  if (!op) return [];
  const columns = new Set(agg.fields.map((f) => f.name));
  const out: UpdateProvSite[] = [];
  for (const s of op.statements) {
    if (!stmtHasProv(s)) continue;
    // A collection `add`/`remove` write site has no column to `put_change`.
    if (s.kind !== "assign") return [];
    const field = s.target.segments[s.target.segments.length - 1];
    if (field === undefined || !columns.has(field)) return [];
    if (!leavesResolveToColumns(s.value, columns)) return [];
    out.push({ field, stmt: s });
  }
  return out;
}

/** Every leaf of the RHS names an aggregate column (as a `param` shadowing it,
 *  or as a `this-prop`), so `record.<column>` off `apply_changes/1` is the value
 *  the operation body would have written. */
function leavesResolveToColumns(e: ExprIR, columns: ReadonlySet<string>): boolean {
  switch (e.kind) {
    case "literal":
      return e.lit !== "now";
    case "ref":
      return (e.refKind === "param" || e.refKind === "this-prop") && columns.has(e.name);
    case "paren":
      return leavesResolveToColumns(e.inner, columns);
    case "unary":
      return leavesResolveToColumns(e.operand, columns);
    case "binary":
      return leavesResolveToColumns(e.left, columns) && leavesResolveToColumns(e.right, columns);
    // Member walks, method calls, derived getters, conversions, `currentUser`
    // — none read cleanly off the applied struct; leave the site uncaptured
    // rather than emit code that raises at runtime.  `false` is the
    // conservative answer (no provenance row, never a broken one).  Named
    // rather than left to a `default:` so a new `ExprIR` kind is a decision.
    case "exists":
    case "action-ref":
    case "authz-filter":
    case "call":
    case "convert":
    case "duration":
    case "i18nFormat":
    case "modelText":
    case "id":
    case "lambda":
    case "list":
    case "match":
    case "member":
    case "method-call":
    case "new":
    case "object":
    case "coalesce":
    case "ternary":
    case "this":
      return false;
    default: {
      const _exhaustive: never = e;
      void _exhaustive;
      return false;
    }
  }
}

/** Every `param`-kind ref name in a (already gate-passed) RHS — the locals the
 *  changeset path has to rewrite onto their shadowed columns. */
function paramLeafNames(e: ExprIR, out: string[] = []): string[] {
  switch (e.kind) {
    case "ref":
      if (e.refKind === "param") out.push(e.name);
      break;
    case "paren":
      paramLeafNames(e.inner, out);
      break;
    case "unary":
      paramLeafNames(e.operand, out);
      break;
    case "binary":
      paramLeafNames(e.left, out);
      paramLeafNames(e.right, out);
      break;
    // Unreachable by construction, not merely harmless: the only caller runs
    // this over `renderableUpdateProvSites`' statements, and that gate already
    // required `leavesResolveToColumns`, whose admitted vocabulary is exactly
    // `literal | ref | paren | unary | binary`.  The two switches must stay
    // arm-for-arm aligned, which is what the `never` below enforces.
    case "exists":
    case "action-ref":
    case "authz-filter":
    case "call":
    case "convert":
    case "duration":
    case "i18nFormat":
    case "modelText":
    case "id":
    case "lambda":
    case "list":
    case "literal":
    case "match":
    case "member":
    case "method-call":
    case "new":
    case "object":
    case "coalesce":
    case "ternary":
    case "this":
      break;
    default: {
      const _exhaustive: never = e;
      void _exhaustive;
    }
  }
  return out;
}

/** True when the aggregate's crudish-update path must re-capture provenance —
 *  gates the `__capture_provenance/1` helper AND the transactional `update`
 *  shape in `repository-emit`, so the two can never disagree.  False ⇒
 *  byte-identical output. */
export function updateCapturesProvenance(agg: AggregateIR): boolean {
  return renderableUpdateProvSites(agg).length > 0;
}

/** The private `__capture_provenance/1` helper for an aggregate's repository:
 *  `{changeset, lineages}` — the changeset with each provenanced field's
 *  co-located `<field>_provenance` column re-stamped, plus the lineage list the
 *  caller pushes onto the trace buffer after a successful save.  Empty string
 *  when the aggregate has no renderable update write site. */
export function renderUpdateProvenanceCapture(agg: AggregateIR, contextModule: string): string {
  const sites = renderableUpdateProvSites(agg);
  if (sites.length === 0) return "";
  // `record` is the PROPOSED row, so a `param` leaf and a `this-prop` leaf alike
  // render as `record.<column>` — the value the operation body would have
  // written.  `this`-props get that from `thisName`; a PARAM is a local the
  // changeset path never binds, so `paramRenames` rewrites each one onto its
  // shadowed column (the `renderableUpdateProvSites` gate is what guarantees
  // every param leaf names one).
  const paramRenames: Record<string, string> = {};
  for (const site of sites) {
    for (const name of paramLeafNames(site.stmt.value)) {
      paramRenames[name] = `record.${snake(name)}`;
    }
  }
  const appModule = contextModule.split(".")[0]!;
  const fieldTypes = new Map(agg.fields.map((f) => [f.name, f.type]));
  const rc: RenderCtx = {
    thisName: "record",
    contextModule,
    paramRenames,
  };
  const lineageVars: string[] = [];
  const body: string[] = [];
  sites.forEach(({ field, stmt }, index) => {
    const inputsVar = `loom_prov_inputs_${index}`;
    const linVar = `loom_lineage_${index}`;
    lineageVars.push(linVar);
    const inputs = collectVanillaLeaves(stmt.value, rc)
      .map(
        (l) =>
          `%{path: ${JSON.stringify(l.path)}, value: ${exLineageValue(l.value, l.type, appModule)}}`,
      )
      .join(", ");
    const computed = exLineageValue(`record.${snake(field)}`, fieldTypes.get(field), appModule);
    const target = `%{type: ${JSON.stringify(stmt.prov.target.type)}, field: ${JSON.stringify(stmt.prov.target.field)}}`;
    body.push(
      `    ${inputsVar} = [${inputs}]`,
      // RS-1 — the lineage map's OWN members stay camelCase: it goes on the wire
      // verbatim, and every other backend's `ProvLineage` spells them
      // `snapshotId` / `computedValue`.  Only the OUTER key
      // (`<field>_provenance`) is the documented snake_case exception.
      `    ${linVar} = %{snapshotId: ${JSON.stringify(stmt.prov.snapshotId)}, target: ${target}, inputs: ${inputsVar}, computedValue: ${computed}}`,
      `    changeset = Ecto.Changeset.put_change(changeset, :${provColumn(field)}, ${linVar})`,
      "",
    );
  });
  return `
  # The generic update persists through \`update_changeset/2\`, so the
  # synthesized \`operation update(...)\` body (and the inline lineage capture the
  # NAMED-operation path emits) never runs.  Re-capture it here against the
  # proposed row, so a provenanced field's lineage names the write that actually
  # produced its current value — exactly what node/python/java/dotnet get by
  # running the op body.  Returns the lineages so the caller can buffer + flush
  # them inside the save transaction, and only on success.
  @spec __capture_provenance(Ecto.Changeset.t()) :: {Ecto.Changeset.t(), [map()]}
  defp __capture_provenance(%Ecto.Changeset{} = changeset) do
    record = Ecto.Changeset.apply_changes(changeset)

${body.join("\n")}    {changeset, [${lineageVars.join(", ")}]}
  end
`;
}
