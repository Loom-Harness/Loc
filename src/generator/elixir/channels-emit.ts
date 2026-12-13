import { DELIVERY_ENVELOPE } from "../../ir/plan/delivery.js";
import { inboxPurgeSql } from "../../ir/plan/index.js";
import { FROZEN_SYSTEM_TABLES } from "../../ir/plan/system-tables.js";
import type { EventIR, StmtIR, TypeIR } from "../../ir/types/loom-ir.js";
import { branchesContain } from "../../ir/util/if-normal-form.js";
import {
  OUTBOX_PURGE_BATCH,
  OUTBOX_PURGE_INTERVAL_SECONDS,
  OUTBOX_RETENTION_DEFAULT_DAYS,
  OUTBOX_RETENTION_ENV,
} from "../../util/channels.js";
import { emissionSink } from "../../util/emission-sink.js";
import { snake, upperFirst } from "../../util/naming.js";
import { RUNTIME_TABLES } from "../../util/runtime-tables.js";
import { RUNTIME_HEADERS } from "../../util/runtime-wire-names.js";
import {
  type BrokerBinding,
  brokerStartPosition,
  topologyOf,
  uniqueBindings,
} from "../_channels/bindings.js";
import { CHANNEL_CONSUMER, CHANNEL_RECONNECT, OUTBOX_RELAY } from "../_channels/delivery-policy.js";
import { decodeField, type WireDecodeTarget } from "../_channels/wire-codec.js";
import { numericEncode } from "../_numeric/target.js";
import { renderPhoenixLogCall } from "../_obs/render-phoenix.js";
import { ELIXIR_RUNTIME as RT } from "../_symbols/plan.js";
import { areaNamespace, platformFile, platformModule } from "./layout.js";
import {
  exCalendarDateWire,
  exEnvelopeInstant,
  exLogInstantType,
} from "./vanilla/codec-spelling-ex.js";
import { ELIXIR_NUMERIC } from "./vanilla/numeric-codec.js";

// ---------------------------------------------------------------------------
// Broker transport for Phoenix/Elixir (M-T4.4 slices 6c + 7d — the Elixir
// leg of the Hono reference driver in
// `src/generator/typescript/emit/channels.ts`).  Emitted only when the
// deployable wires a broker-bound channelSource via `channels:` — redis
// `broadcast`/`ephemeral` (Redix, MIT — design §6a) or rabbitmq
// `queue`/`ephemeral`+`work` (hex `amqp`, MIT); channel-less projects stay
// byte-identical.
//
// Phoenix has no listener annotation to drop, so the design-§4 delivery-
// uniformity rule lives in ONE seam: `<App>.Platform.Channels.dispatch/2` replaces
// the producer-side `<Ctx>.Dispatcher.dispatch/1` call sites when channels
// are wired — an ephemeral broker-routed event encodes to the CloudEvents
// envelope and publishes inline, never fanning out locally; a durable
// (`work`) event lands in `_outbox` — and because an aggregate-writing
// emit site (a named / returning operation, see `opEmitsDurableEvent`) wraps
// its persist AND its emit in one `Repo.transaction`, that row commits
// atomically with the state change (design §1) — and the `OutboxRelay`
// publishes it on drain with the row id as the envelope id (design §5).  An
// emit site with no enclosing write (timer tick, relay re-entry) has no
// transaction to join and inserts on its own checkout.  Everything else
// forwards to the local dispatcher (nil for a context without one).
// The `<App>.Platform.ChannelConsumer`
// GenServer subscribes (Redix.PubSub for redis; a durable competing group
// queue with manual ack + bounded retry + DLX parking for rabbit — §4) and
// feeds decoded events into the LOCAL `<Ctx>.Dispatcher` directly
// (loop-safe: a consumed event never re-enters the tee; reactor re-emits
// DO go through the tee, so choreography chains re-publish — .NET/Java
// parity).
// ---------------------------------------------------------------------------

/** Per-deployable channels config threaded into the emit sites that render a
 *  `Dispatcher.dispatch` line — presence switches the line to the tee. */
export interface ElixirChannelsCfg {
  appModule: string;
  /** Event type names carried by a wired broker-bound channel. */
  brokerEvents: ReadonlySet<string>;
  /** Event type names the `<App>.Platform.Channels` tee routes to `record_durable/2` —
   *  i.e. the ones whose dispatch is an `_outbox` INSERT rather than a
   *  fan-out.  The emit sites read this to decide whether the persist + emit
   *  pair has to run inside one `Repo.transaction` (docs/channels.md:
   *  the outbox row commits with the aggregate change).
   *  Empty on a purely ephemeral wiring, which keeps those emit sites
   *  byte-identical. */
  durableEvents: ReadonlySet<string>;
  /** Event name → owning-context module prefix (`<App>.<Ctx>`) for events
   *  consumed through a wired-but-foreign channel — the dispatcher and
   *  handler pattern-matches qualify the struct with the OWNING context. */
  foreignEventModules: ReadonlyMap<string, string>;
}

/** The dispatch line an emit site renders.  With channels wired, ALL events
 *  route through the tee (which forwards non-broker events to the local
 *  dispatcher); without, the legacy local-dispatcher call (or nothing). */
export function elixirDispatchCall(
  evVar: string,
  contextModule: string,
  hasDispatcher: boolean,
  channels: ElixirChannelsCfg | undefined,
  /** A REQUEST-path site that runs after its command committed: route the
   *  local fan-out through `<Ctx>.Dispatcher.AfterCommit`, which isolates a
   *  reactor failure (H-28).  Relay / consumer / scheduler sites leave it off. */
  afterCommit = false,
): string | null {
  const dispatcher = `${contextModule}.Dispatcher${afterCommit ? ".AfterCommit" : ""}`;
  if (channels) {
    const local = hasDispatcher ? dispatcher : "nil";
    return `${channels.appModule}.Platform.Channels.dispatch(${evVar}, ${local})`;
  }
  return hasDispatcher ? `${dispatcher}.dispatch(${evVar})` : null;
}

/** Does this operation `emit` an event the `<App>.Platform.Channels` tee records in
 *  `_outbox`?  Such an emit site is an outbox INSERT, and design §1
 *  requires it to ride the SAME `Repo.transaction` as the aggregate write —
 *  so the persist tail wraps itself in one.  An op that emits only ephemeral
 *  events (or none, or runs without channels) answers `false` and keeps the
 *  plain post-commit fan-out. */
export function opEmitsDurableEvent(
  op: { statements: readonly StmtIR[] },
  channels: ElixirChannelsCfg | undefined,
): boolean {
  if (!channels || channels.durableEvents.size === 0) return false;
  const durable = channels.durableEvents;
  return op.statements.some((s) =>
    branchesContain(s, (n) => n.kind === "emit" && durable.has(n.eventName)),
  );
}

/** Elixir expression serialising one event struct field into its envelope-data
 *  value (DSL-keyed JSON; wire parity with the Hono/Python/.NET/Java codecs:
 *  datetimes as ISO-8601 strings, money as decimal strings, ids as strings). */
function encodeExpr(access: string, t: TypeIR): string {
  const inner = t.kind === "optional" ? t.inner : t;
  if (inner.kind === "primitive" && inner.name === "datetime") {
    // The RS-38 wire instant (the `Codec` fact's envelope ruling) — nil-safe.
    return exEnvelopeInstant(access);
  }
  if (inner.kind === "primitive" && inner.name === "date") {
    return t.kind === "optional"
      ? `${access} && ${exCalendarDateWire(access)}`
      : exCalendarDateWire(access);
  }
  if (inner.kind === "primitive" && inner.name === "money") {
    // money pins the FIXED wire scale (RS-12) — a bare `Decimal.to_string`
    // echoes whatever scale the domain value happens to carry rather than the
    // canonical 4dp `domainToWire`'s cross-backend siblings apply (the java/
    // .NET channel-envelope class this docstring's "wire parity" claims,
    // M-T9.36).  `numericEncode`'s `projection-read` leaf is the shape that
    // already spells "round then explicitly to_string" (`__money_wire/1`).
    const encoded = numericEncode(ELIXIR_NUMERIC, "money", "projection-read", access);
    return t.kind === "optional" ? `${access} && ${encoded}` : encoded;
  }
  if (inner.kind === "primitive" && inner.name === "decimal") {
    // plain decimal stays numeric on other backends, but Elixir's Decimal has
    // no native JSON number form — Jason encodes Decimal via its
    // String.Chars, which matches the string-tolerant decoders on every
    // consumer.  (No fixed-scale requirement here — RS-24 is float64, not a
    // pinned scale — so this is a wire-FORM choice, not a codec boundary.)
    return t.kind === "optional"
      ? `${access} && Decimal.to_string(${access})`
      : `Decimal.to_string(${access})`;
  }
  return access;
}

/** Elixir expression reconstructing one struct field from the decoded
 *  envelope-data map. */
/** Elixir's `WireDecodeTarget` — the leaf half of the shared channel wire
 *  codec (`src/generator/_channels/wire-codec.ts`).
 *
 *  Behaviour is unchanged from the private `decodeExpr` this replaces (the
 *  port is byte-identical); what moved out is the `TypeIR.kind` DISPATCH,
 *  which now lives once, is exhaustive, and `never`-checks.
 *
 *  Elixir is the one backend whose pre-port codec was already mostly
 *  identity — a decoded JSON map IS the struct's field vocabulary — so only
 *  the two types with no JSON form of their own convert. */
const ELIXIR_WIRE_DECODE: WireDecodeTarget = {
  lang: "elixir",
  read: (payload, field) => `${payload}[${JSON.stringify(field)}]`,
  primitive: {
    datetime: (e) => `elem(DateTime.from_iso8601(${e}), 1)`,
    date: (e) => `Date.from_iso8601!(${e})`,
    // `Decimal` has no native JSON form on either side of this wire, so both
    // money and plain decimal cross as strings and rebuild the same way.
    money: (e) => `Decimal.new(${e})`,
    decimal: (e) => `Decimal.new(${e})`,
    int: (e) => e,
    long: (e) => e,
    bool: (e) => e,
    string: (e) => e,
    guid: (e) => e,
    json: (e) => e,
    File: (e) => e,
    duration: (e) => e,
  },
  // Ecto ids and enum values are plain strings/atoms off the decoded map.
  id: (e) => e,
  enumValue: (e) => e,
  // `x && conv` — Elixir's own nil-guard.  Applied ONLY when there is
  // something to guard: for an identity leaf the pre-port codec emitted the
  // bare read, and `data["x"] && data["x"]` would be both noisier and a
  // different value for `false`.
  optional: (e, decoded) => (decoded === e ? e : `${e} && ${decoded}`),
  passthrough: (e) => e,
};

function decodeExpr(name: string, t: TypeIR): string {
  return decodeField(
    "data",
    { name, type: t, optional: t.kind === "optional" },
    ELIXIR_WIRE_DECODE,
  );
}

export interface ElixirChannelFiles {
  files: Map<string, string>;
  /** application.ex child-spec lines: the named Redix connections + (when a
   *  consumer route exists) the ChannelConsumer GenServer. */
  children: string[];
}

/** One consumer route: a decoded event fans into each subscribed hosted
 *  context's local dispatcher. */
export interface ElixirConsumerRoute {
  event: string;
  /** Owning-context module prefix (`<App>.<Ctx>`) — the struct's home. */
  eventCtxModule: string;
  /** Hosted-context dispatcher modules to invoke (`<App>.<Ctx>.Dispatcher`). */
  dispatchers: string[];
}

/** The STANDALONE (no-broker) transactional-outbox tier
 *  (docs/channels.md) — the Elixir analogue of node's
 *  `createOutboxDispatcher`/`startOutboxRelay` and the Java LoomEventOutbox +
 *  LocalOutboxRelay.  A durable (`retention: log | work`) channel with NO
 *  `channelSource` still gets crash-safe in-process delivery:
 *
 *   - `<App>.Platform.Channels.dispatch/2` (the same tee seam the emit sites already
 *     call) routes a DURABLE event to `record_durable/2` — an Ecto insert into
 *     `_outbox` — instead of fanning it out inline (closing the crash
 *     window); ephemeral events dispatch locally as before.  The atomicity half
 *     is the CALLER's: an emit site that also writes the aggregate wraps its
 *     `persist_change` AND its dispatch in one `<App>.Repo.transaction`, so the
 *     insert genuinely joins that transaction and the row commits with the state
 *     change (design §1 — see `opEmitsDurableEvent` and the persist tails in
 *     `vanilla/context-emit.ts` / `vanilla/operation-returns-emit.ts`).  A
 *     write-less emit site (timer tick, relay re-entry) has no transaction to
 *     join; its insert is a standalone statement, which is all §1 asks for since
 *     there is no aggregate change to be atomic with.
 *   - `<App>.Platform.LocalOutboxRelay` (a GenServer poll loop) drains undispatched rows,
 *     decodes each back to its struct, parks the row id on the process
 *     dictionary (every consumer claims it in the consumer inbox), and
 *     broadcasts it to every hosted context Dispatcher — the subscriber handles
 *     it, non-subscribers no-op (the Dispatcher's catch-all clause).  A
 *     reactor's own durable emit re-enters the tee → the next drain, so
 *     choreography rides the outbox.
 *
 *  Emitted only when hosted durable events ride NO broker; the broker path owns
 *  the `channels:`-wired case (one relay drains `_outbox`). */
/** The `<App>.Platform.Channels` helpers carrying the EVENT ORIGIN (ruling D1) — the
 *  outbox payload stamp (`with_origin/1`), the relay's origin split, and the
 *  envelope extension attributes.  Empty without auth. */
function originHelpers(webModule: string, outbox: boolean, envelope: boolean): string {
  return `${
    outbox
      ? `
  # The raising process's event origin (ruling D1) rides the outbox row under
  # the reserved key, so the relay delivers it as that tenant's system principal.
  defp with_origin(data) do
    case ${webModule}.Platform.Auth.current_event_origin() do
      nil -> data
      origin -> Map.put(data, "${DELIVERY_ENVELOPE.originKey}", origin)
    end
  end

  # Split a drained row's payload into its origin and the event's own data.
  defp pop_origin(data) when is_map(data), do: Map.pop(data, "${DELIVERY_ENVELOPE.originKey}")
`
      : ""
  }${
    envelope
      ? `
  # The ambient event origin as CloudEvents extension attributes (absent slot ⇒
  # attribute omitted).
  defp put_origin(envelope) do
    case ${webModule}.Platform.Auth.current_event_origin() do
      nil ->
        envelope

      origin ->
        envelope
        |> put_present("tenantid", origin["tenant"])
        |> put_present("${DELIVERY_ENVELOPE.attr.causedBy}", origin["causedBy"])
    end
  end

  defp put_present(map, _key, nil), do: map
  defp put_present(map, key, value), do: Map.put(map, key, value)

  @doc """
  Run \`fun\` as the system principal of the event origin a received envelope
  names (ruling D1) — the consuming reactor runs in the tenant that raised it.
  """
  def as_envelope_origin(envelope, fun) do
    origin = %{
      "tenant" => envelope["tenantid"],
      "causedBy" => envelope["${DELIVERY_ENVELOPE.attr.causedBy}"]
    }

    origin = if Enum.all?(Map.values(origin), &is_nil/1), do: nil, else: origin
    ${webModule}.Platform.Auth.with_event_origin(origin, fun)
  end
`
      : ""
  }`;
}

/** The outbox relay GenServer shared by the standalone and broker tiers —
 *  only the per-row delivery (`deliverBody`, the lines before the row is
 *  marked dispatched) differs.  It polls the pending rows (undispatched, not
 *  dead); a row whose attempts reach the budget is stamped `dead_at`, leaves
 *  the poll and logs event_dead_lettered once.  A separate timer purges
 *  dispatched rows older than the retention window in bounded batches;
 *  dead rows are never purged. */
function elixirOutboxRelayModule(
  appModule: string,
  name: string,
  deliverBody: string,
  /** The delivery publishes through a broker: an unreachable broker halts the
   *  pass and backs off without spending the row's attempt budget. */
  brokerAware = false,
  /** The relay takes only rows of these event types: set when a broker relay
   *  and a local relay share _outbox, so each row has one relay. */
  types?: readonly string[],
): string {
  const typeAttr = types ? `\n  @types ${JSON.stringify([...types].sort())}\n` : "";
  const typeWhere = types ? " and o.type in ^@types" : "";
  const deadLetteredLog = renderPhoenixLogCall("eventDeadLettered", [
    { name: "id", valueExpr: "row.id" },
    { name: "type", valueExpr: "row.type" },
    { name: "attempts", valueExpr: "attempts" },
    { name: "error", valueExpr: "inspect(error)" },
  ]);
  const purgeErrorLog = renderPhoenixLogCall("outboxRelayError", [
    { name: "error", valueExpr: "inspect(error)" },
  ]);
  return `defmodule ${appModule}.Platform.${name} do
  use GenServer
  import Ecto.Query
  require Logger${typeAttr}

  @interval_ms ${OUTBOX_RELAY.intervalMs}
  @max_attempts ${OUTBOX_RELAY.maxAttempts}
  @batch ${OUTBOX_RELAY.batchSize}
  @purge_interval_ms ${OUTBOX_PURGE_INTERVAL_SECONDS * 1000}
  @purge_batch ${OUTBOX_PURGE_BATCH}
  @default_retention_days ${OUTBOX_RETENTION_DEFAULT_DAYS}
  @max_backoff_ms ${OUTBOX_RELAY.maxBackoffMs}

  def start_link(_opts), do: GenServer.start_link(__MODULE__, :ok, name: __MODULE__)

  @impl true
  def init(:ok) do
    Process.send_after(self(), :drain, @interval_ms)
    Process.send_after(self(), :purge, @purge_interval_ms)
    {:ok, %{failures: 0}}
  end

  # A failing pass (pool exhausted, database or broker briefly unreachable) is
  # logged and retried after a capped exponential backoff; it never escapes the
  # GenServer, so an outage cannot exhaust the supervisor's restart intensity.
  @impl true
  def handle_info(:drain, state) do
    case drain() do
      :ok ->
        Process.send_after(self(), :drain, @interval_ms)
        {:noreply, %{state | failures: 0}}

      {:error, error} ->
        ${purgeErrorLog}
        failures = state.failures + 1
        Process.send_after(self(), :drain, backoff_ms(failures))
        {:noreply, %{state | failures: failures}}
    end
  end

  def handle_info(:purge, state) do
    purge()
    Process.send_after(self(), :purge, @purge_interval_ms)
    {:noreply, state}
  end

  defp backoff_ms(failures), do: min(@interval_ms * Integer.pow(2, min(failures, ${OUTBOX_RELAY.maxBackoffDoublings})), @max_backoff_ms)

  defp drain do
${
  brokerAware
    ? `    # The pass claims its batch: one transaction locks the rows it takes and
    # skips the ones another relay holds, so competing replicas never publish
    # the same row.  The delivery only publishes, so nothing joins the
    # transaction but this relay's own row updates.
    case ${appModule}.Repo.transaction(fn ->
           ${platformModule(appModule, "RepoRecords")}.all(
             from(o in ${appModule}.Platform.LoomOutbox,
               where: is_nil(o.dispatched_at) and is_nil(o.dead_at)${typeWhere},
               order_by: [asc: o.occurred_at],
               limit: @batch,
               lock: "FOR UPDATE SKIP LOCKED"
             )
           )
           |> Enum.reduce_while(:ok, fn row, :ok ->
             case deliver(row) do
               :ok -> {:cont, :ok}
               {:halt, error} -> {:halt, {:error, error}}
             end
           end)
         end) do
      {:ok, result} -> result
      {:error, error} -> {:error, error}
    end
`
    : `    ${platformModule(appModule, "RepoRecords")}.all(
      from(o in ${appModule}.Platform.LoomOutbox,
        where: is_nil(o.dispatched_at) and is_nil(o.dead_at)${typeWhere},
        order_by: [asc: o.occurred_at],
        limit: @batch
      )
    )
    |> Enum.each(&deliver/1)

    :ok
`
}  rescue
    error -> {:error, error}
  catch
    :exit, reason -> {:error, {:exit, reason}}
  end

  # Retention: delete a bounded batch of dispatched rows older than
  # ${OUTBOX_RETENTION_ENV} days.  A failed purge is logged and retried on the
  # next interval — it never blocks delivery.
  defp purge do
    cutoff = DateTime.add(DateTime.utc_now(), -retention_days() * 86_400, :second)

    expired =
      from(o in ${appModule}.Platform.LoomOutbox,
        where: o.dispatched_at < ^cutoff,
        select: o.id,
        limit: @purge_batch
      )

    ${appModule}.Repo.delete_all(from(o in ${appModule}.Platform.LoomOutbox, where: o.id in subquery(expired)))
  rescue
    error ->
      ${purgeErrorLog}
  end

  defp retention_days do
    case Integer.parse(System.get_env(${JSON.stringify(OUTBOX_RETENTION_ENV)}) || "") do
      {days, ""} when days > 0 -> days
      _ -> @default_retention_days
    end
  end

  defp deliver(row) do
${deliverBody}

    ${appModule}.Repo.update_all(
      from(o in ${appModule}.Platform.LoomOutbox, where: o.id == ^row.id),
      set: [dispatched_at: DateTime.utc_now()]
    )

    :ok
  rescue${
    brokerAware
      ? `
    error in ${appModule}.Platform.BrokerUnavailable -> {:halt, error}
`
      : ""
  }
    error ->
      attempts = row.attempts + 1
      dead_at = if attempts >= @max_attempts, do: DateTime.utc_now()

      ${appModule}.Repo.update_all(
        from(o in ${appModule}.Platform.LoomOutbox, where: o.id == ^row.id),
        set: [attempts: attempts, dead_at: dead_at]
      )

      if dead_at do
        ${deadLetteredLog}
      end

      :ok
  end
end
`;
}

export function emitElixirStandaloneOutbox(
  appName: string,
  appModule: string,
  /** Hosted durable event IRs + their owning-context module (for encode/decode
   *  clauses and the `@durable` set). */
  durable: { ev: EventIR; ctxModule: string }[],
  /** Hosted context Dispatcher modules the relay broadcasts a decoded event to
   *  (each no-ops on a non-matching struct). */
  dispatchers: string[],
  /** The deployable carries auth: rows record the EVENT ORIGIN and the relay
   *  delivers each as its system principal (ruling D1). */
  carriesOrigin = false,
  /** On a broker-wired deployable the broker tee owns `<App>.Platform.Channels` and the
   *  `LoomOutbox` schema: this tier is then `<App>.Platform.LocalOutbox`, the broker
   *  tee's local fallthrough, and its relay takes only its own event types. */
  besideBroker?: { emitsSchema: boolean },
): ElixirChannelFiles {
  const tee = besideBroker ? "LocalOutbox" : "Channels";
  const files = emissionSink("generator/elixir/channels-emit");
  const webModule = `${appModule}Web`;
  const children: string[] = [];
  const durableNames = [...new Set(durable.map((d) => d.ev.name))].sort();
  const encodeClauses = durable.map(({ ev, ctxModule }) => {
    const pairs = ev.fields.map(
      (f) => `      ${JSON.stringify(f.name)} => ${encodeExpr(`ev.${snake(f.name)}`, f.type)}`,
    );
    return `  def encode_data(%${areaNamespace(ctxModule, "events")}.${upperFirst(ev.name)}{} = ev) do\n    %{\n${pairs.join(",\n")}\n    }\n  end`;
  });
  const decodeClauses = durable.map(({ ev, ctxModule }) => {
    const pairs = ev.fields.map((f) => `      ${snake(f.name)}: ${decodeExpr(f.name, f.type)}`);
    return `  def decode(${JSON.stringify(ev.name)}, data) do\n    %${areaNamespace(ctxModule, "events")}.${upperFirst(ev.name)}{\n${pairs.join(",\n")}\n    }\n  end`;
  });
  files.set(
    besideBroker ? platformFile(appName, "LocalOutbox") : platformFile(appName, "Channels"),
    `# Auto-generated.  ${besideBroker ? "Local outbox tee (beside the broker tee)" : "Standalone (no-broker) outbox tee"}
# (docs/channels.md): a durable event is recorded in
# ${RUNTIME_TABLES.outbox} instead of fanning out inline; \`${appModule}.Platform.LocalOutboxRelay\`
# redelivers it post-commit.  The insert runs inside the CALLER's Repo
# transaction — an aggregate-writing emit site wraps its \`persist_change\` and
# its \`dispatch/2\` in one \`${appModule}.Repo.transaction\`, so the owed-event row
# commits (or rolls back) with the state change.  Ephemeral events dispatch to
# the local context dispatcher as before.
defmodule ${appModule}.Platform.${tee} do
  @durable MapSet.new(${JSON.stringify(durableNames)})

  def dispatch(ev, local_dispatcher) do
    type = ev.__struct__ |> Module.split() |> List.last()

    if MapSet.member?(@durable, type) do
      record_durable(type, ev)
    else
      if local_dispatcher, do: local_dispatcher.dispatch(ev), else: :ok
    end
  end

  defp record_durable(type, ev) do
    %${appModule}.Platform.LoomOutbox{
      type: type,
      payload: ${carriesOrigin ? "with_origin(encode_data(ev))" : "encode_data(ev)"},
      occurred_at: DateTime.utc_now()
    }
    |> ${platformModule(appModule, "RepoRecords")}.insert!()

    :ok
  end
${originHelpers(webModule, carriesOrigin, false)}
  @doc """
  A drained durable outbox row is decoded and delivered to the LOCAL context
  dispatchers here (the row id already parked on the process dictionary by the
  relay, so a redelivery no-ops via the saga marker).  Every hosted dispatcher
  is tried — the subscriber handles it, the rest no-op (catch-all clause).
  """
  def dispatch_from_relay(type, data) do${
    carriesOrigin
      ? `
    {origin, data} = pop_origin(data)
`
      : ""
  }
    case decode(type, data) do
      nil ->
        :unrouted

      ev ->
        ${
          carriesOrigin
            ? `${webModule}.Platform.Auth.with_event_origin(origin, fn ->
          Enum.each([${dispatchers.join(", ")}], fn dispatcher -> dispatcher.dispatch(ev) end)
        end)`
            : `Enum.each([${dispatchers.join(", ")}], fn dispatcher -> dispatcher.dispatch(ev) end)`
        }

        :ok
    end
  end

${encodeClauses.join("\n\n")}

${decodeClauses.join("\n\n")}

  def decode(_type, _data), do: nil
end
`,
  );
  if (!besideBroker || besideBroker.emitsSchema)
    files.set(
      platformFile(appName, "LoomOutbox"),
      `# Auto-generated.  One owed durable event (docs/channels.md):
# written by \`${appModule}.Platform.${tee}.dispatch/2\` inside the caller's Repo
# transaction (an aggregate-writing emit site opens one around persist+dispatch,
# so the row commits with the state change), drained by
# \`${appModule}.Platform.LocalOutboxRelay\`.  Maps the shared
# ${RUNTIME_TABLES.outbox} table the module migrations own.
defmodule ${appModule}.Platform.LoomOutbox do
  use Ecto.Schema

  @primary_key {:id, :binary_id, autogenerate: true}
  schema "${RUNTIME_TABLES.outbox}" do
    field :occurred_at, ${exLogInstantType()}
    field :type, :string
    field :payload, :map
    field :dispatched_at, ${exLogInstantType()}
    field :attempts, :integer, default: 0
    field :dead_at, ${exLogInstantType()}
  end
end
`,
    );
  files.set(
    platformFile(appName, "LocalOutboxRelay"),
    `# Auto-generated.  Standalone transactional-outbox relay
# (docs/channels.md): drains pending ${RUNTIME_TABLES.outbox} rows in
# occurred_at order and delivers them to the LOCAL context dispatchers
# at-least-once.  The row id rides the process dictionary, and every consumer
# claims it in the consumer inbox, so a redelivery applies once.
${elixirOutboxRelayModule(
  appModule,
  "LocalOutboxRelay",
  `    Process.put(:${RT.eventId}, row.id)

    try do
      ${appModule}.Platform.${tee}.dispatch_from_relay(row.type, row.payload)
    after
      Process.delete(:${RT.eventId})
    end`,
  false,
  besideBroker ? durableNames : undefined,
)}`,
  );
  children.push(`      ${appModule}.Platform.LocalOutboxRelay`);
  return { files, children };
}

export function emitElixirChannelFiles(
  appName: string,
  appModule: string,
  bindings: BrokerBinding[],
  /** Carried event IRs paired with their owning-context module prefix. */
  carried: { ev: EventIR; ctxModule: string }[],
  routes: ElixirConsumerRoute[],
  /** M-T4.4: hosted durable events ride a broker-bound
   *  `queue`/`work` channel — the tee records them in `_outbox`
   *  (joining the caller's Repo transaction, which an aggregate-writing emit
   *  site opens around persist + dispatch) and the OutboxRelay publishes
   *  on drain with the row id as the envelope id (design §5).  False on
   *  consumers that don't host the durable channel's context. */
  opts: {
    durableBroker: boolean;
    carriesOrigin?: boolean;
    /** The deployable also hosts durable events no binding carries: the tee's
     *  local fallthrough goes through `<App>.Platform.LocalOutbox`, which records them,
     *  and the broker relay takes only the broker-routed rows. */
    localOutbox?: boolean;
    /** The consumer parks the envelope id in the process dictionary for the
     *  dispatch it runs: a consumer claims in the inbox, or the relay sets the
     *  same carrier.  Defaults to `durableBroker`. */
    parksEventId?: boolean;
  } = { durableBroker: false },
): ElixirChannelFiles {
  const topo = topologyOf(bindings);
  // `carriesOrigin`: the deployable carries auth — envelopes and outbox rows
  // carry the raising process's EVENT ORIGIN and the consumer / relay deliver
  // as its system principal (ruling D1).
  const carriesOrigin = opts.carriesOrigin ?? false;
  const webModule = `${appModule}Web`;
  const asOrigin = (inner: string): string =>
    carriesOrigin
      ? `${appModule}.Platform.Channels.as_envelope_origin(envelope, fn -> ${inner} end)`
      : inner;
  const unique = uniqueBindings(bindings);
  const hasRedis = unique.some((b) => b.transport === "redis");
  const hasRabbit = unique.some((b) => b.transport === "rabbitmq");
  const hasKafka = unique.some((b) => b.transport === "kafka");
  // event type -> binding, split by durability (design §5): ephemeral events
  // publish inline in the tee; durable (`work`) events ride the outbox relay.
  const routing = new Map<string, BrokerBinding>();
  const durableRouting = new Map<string, BrokerBinding>();
  for (const b of unique) {
    const target = b.retention === "ephemeral" ? routing : durableRouting;
    for (const evName of b.events) {
      if (!target.has(evName)) target.set(evName, b);
    }
  }
  // One named connection process per unique env var (URL): a Redix conn for
  // redis, a ChannelBroker GenServer (holding the AMQP channel) for rabbit.
  const connByEnv = new Map<string, string>();
  const transportByEnv = new Map<string, string>();
  for (const b of unique) {
    if (!connByEnv.has(b.envVar)) {
      connByEnv.set(b.envVar, `:loom_channels_${connByEnv.size}`);
      transportByEnv.set(b.envVar, b.transport);
    }
  }

  const tupleFor = (b: BrokerBinding): string =>
    `{${JSON.stringify(b.address)}, ${JSON.stringify(b.contextName)}, ${connByEnv.get(b.envVar)}, :${b.transport === "rabbitmq" ? "rabbitmq" : b.transport === "kafka" ? "kafka" : "redis"}}`;
  const routingMap = (entries: Map<string, BrokerBinding>): string =>
    entries.size === 0
      ? "%{}"
      : `%{\n${[...entries.entries()]
          .map(([evName, b]) => `    ${JSON.stringify(evName)} => ${tupleFor(b)}`)
          .join(",\n")}\n  }`;

  const carriedRouted = carried.filter(
    ({ ev }) => routing.has(ev.name) || durableRouting.has(ev.name),
  );
  const encodeClauses = carriedRouted.map(({ ev, ctxModule }) => {
    const pairs = ev.fields.map(
      (f) => `      ${JSON.stringify(f.name)} => ${encodeExpr(`ev.${snake(f.name)}`, f.type)}`,
    );
    return `  def encode_data(%${areaNamespace(ctxModule, "events")}.${upperFirst(ev.name)}{} = ev) do\n    %{\n${pairs.join(",\n")}\n    }\n  end`;
  });
  const decodeClauses = carriedRouted.map(({ ev, ctxModule }) => {
    const pairs = ev.fields.map((f) => `      ${snake(f.name)}: ${decodeExpr(f.name, f.type)}`);
    return `  def decode(${JSON.stringify(ev.name)}, data) do\n    %${areaNamespace(ctxModule, "events")}.${upperFirst(ev.name)}{\n${pairs.join(",\n")}\n    }\n  end`;
  });

  const publishFailedLog = renderPhoenixLogCall("channelPublishFailed", [
    { name: "address", valueExpr: "address" },
    { name: "type", valueExpr: "type" },
    { name: "id", valueExpr: "id" },
    { name: "error", valueExpr: "Exception.message(error)" },
  ]);
  const publishedLog = renderPhoenixLogCall("channelPublished", [
    { name: "address", valueExpr: "address" },
    { name: "type", valueExpr: "type" },
    { name: "id", valueExpr: "id" },
  ]);

  // Kafka: the channel's `key:` field per address — the envelope
  // stamps its value as `partitionkey`, kafka's partition key (design §4).  A
  // separate map so the routing tuples keep their 4-tuple shape.
  const keyedBindings = unique.filter((b) => b.key !== undefined);
  const channelKeysMap =
    keyedBindings.length === 0
      ? "%{}"
      : `%{\n${[...new Map(keyedBindings.map((b) => [b.address, b.key] as const)).entries()]
          .map(([addr, key]) => `    ${JSON.stringify(addr)} => ${JSON.stringify(key)}`)
          .join(",\n")}\n  }`;
  // With kafka wired, `transmit` gains a key argument (redis/rabbit ignore
  // it) and the publish sites thread `partitionkey` ?? envelope id through; a
  // kafka-less project keeps the 4-arity output byte-identical.
  const transmitCall = (idVar: string): string =>
    hasKafka
      ? `transmit(transport, conn, address, Map.get(envelope, "${DELIVERY_ENVELOPE.attr.partitionKey}", ${idVar}), Jason.encode!(envelope))`
      : "transmit(transport, conn, address, Jason.encode!(envelope))";

  const files = emissionSink("generator/elixir/channels-emit");
  files.set(
    platformFile(appName, "Channels"),
    `# Auto-generated.  Broker channel tee (channels.md).
#
# \`dispatch/2\` replaces the per-context \`Dispatcher.dispatch/1\` at every
# producer-side emit seam when channels are wired: a broker-routed event is
# PUBLISHED (CloudEvents 1.0 envelope over the wired broker transport) and
# never fanned out locally — co-located consumers receive it through their
# subscription exactly like remote ones.  Everything else forwards to the
# local dispatcher (nil when the context has none).
defmodule ${appModule}.Platform.BrokerUnavailable do
  defexception [:reason]

  @impl true
  def message(%{reason: reason}), do: "broker unavailable: #{inspect(reason)}"
end

defmodule ${appModule}.Platform.Channels do
  require Logger

  @routing ${routingMap(routing)}
${
  opts.durableBroker
    ? `
  @durable_routing ${routingMap(durableRouting)}
`
    : ""
}${
  hasKafka
    ? `
  # The channel's \`key:\` field per address — its value rides the envelope
  # as \`${DELIVERY_ENVELOPE.attr.partitionKey}\`, kafka's partition key (design §4).
  @channel_keys ${channelKeysMap}
`
    : ""
}
  def dispatch(ev, local_dispatcher) do
    type = ev.__struct__ |> Module.split() |> List.last()
${
  opts.durableBroker
    ? `
    case Map.fetch(@durable_routing, type) do
      {:ok, _} ->
        # Design §5: durable (work) events land in ${RUNTIME_TABLES.outbox} inside the
        # caller's Repo transaction — an aggregate-writing emit site wraps
        # persist + dispatch in one, so the row commits with the state change
        # (§1); the OutboxRelay publishes on drain.
        record_durable(type, ev)

      :error ->
        dispatch_ephemeral(type, ev, local_dispatcher)
    end
  end

  defp dispatch_ephemeral(type, ev, local_dispatcher) do`
    : ""
}
    case Map.fetch(@routing, type) do
      {:ok, {address, context, conn, transport}} ->
        ${platformModule(appModule, "PostCommit")}.run(fn -> publish(transport, conn, address, context, type, ev) end)

      :error ->
        ${opts.localOutbox ? `${appModule}.Platform.LocalOutbox.dispatch(ev, local_dispatcher)` : "if local_dispatcher, do: local_dispatcher.dispatch(ev), else: :ok"}
    end
  end
${
  opts.durableBroker
    ? `
  defp record_durable(type, ev) do
    %${appModule}.Platform.LoomOutbox{
      type: type,
      payload: ${carriesOrigin ? "with_origin(encode_data(ev))" : "encode_data(ev)"},
      occurred_at: DateTime.utc_now()
    }
    |> ${platformModule(appModule, "RepoRecords")}.insert!()

    :ok
  end

  @doc """
  Design §5, the relay half of the producer split: a drained durable outbox
  row publishes here, carrying its row id as the envelope id — the stable
  consumer-side idempotency key across broker redeliveries.
  """
  def publish_from_relay(type, data, event_id) do${
    carriesOrigin
      ? `
    {origin, data} = pop_origin(data)
    ${webModule}.Platform.Auth.with_event_origin(origin, fn -> publish_relayed(type, data, event_id) end)
  end

  defp publish_relayed(type, data, event_id) do`
      : ""
  }
    case Map.fetch(@durable_routing, type) do
      {:ok, {address, context, conn, transport}} ->
        envelope = envelope_for(address, context, type, event_id, data)${carriesOrigin ? " |> put_origin()" : ""}
        ${transmitCall("event_id")}
        id = event_id
        ${publishedLog}
        :ok

      :error ->
        :unrouted
    end
  end
`
    : ""
}
  defp publish(transport, conn, address, context, type, ev) do
    id =
      Integer.to_string(System.system_time(:millisecond), 16) <>
        "-" <> Integer.to_string(:erlang.unique_integer([:positive]), 16)

    envelope = envelope_for(address, context, type, id, encode_data(ev))${carriesOrigin ? " |> put_origin()" : ""}

    # An ephemeral channel is at-most-once and publishes after the command
    # committed: a broker that is down loses the envelope, never the
    # command's answer.
    try do
      ${transmitCall("id")}
      ${publishedLog}
    rescue
      error in ${appModule}.Platform.BrokerUnavailable ->
        ${publishFailedLog}
    end

    :ok
  end

${originHelpers(webModule, carriesOrigin && opts.durableBroker, carriesOrigin)}
  defp envelope_for(address, context, type, id, data) do
    ${hasKafka ? "envelope = " : ""}%{
      "specversion" => "1.0",
      "id" => id,
      "type" => context <> "." <> type,
      "source" => "${topo.sourcePrefix}/" <> context,
      "time" => ${exEnvelopeInstant("DateTime.utc_now()")},
      "datacontenttype" => "application/json",
      "${DELIVERY_ENVELOPE.attr.channel}" => address,
      "data" => data
    }${
      hasKafka
        ? `

    key_field = Map.get(@channel_keys, address)
    key_value = if key_field, do: data[key_field]

    if key_value != nil do
      Map.put(envelope, "${DELIVERY_ENVELOPE.attr.partitionKey}", to_string(key_value))
    else
      envelope
    end`
        : ""
    }
  end
${
  hasRedis
    ? hasKafka
      ? `
  defp transmit(:redis, conn, address, _key, json) do
    redis_publish(conn, address, json)
  end
`
      : `
  defp transmit(:redis, conn, address, json) do
    redis_publish(conn, address, json)
  end
`
    : ""
}${
  hasRedis
    ? `
  defp redis_publish(conn, address, json) do
    case Redix.command(conn, ["PUBLISH", address, json]) do
      {:ok, _} -> :ok
      {:error, reason} -> raise ${appModule}.Platform.BrokerUnavailable, reason: reason
    end
  end
`
    : ""
}${
  hasRabbit
    ? hasKafka
      ? `
  defp transmit(:rabbitmq, conn, address, _key, json) do
    call_broker(conn, {:publish, address, json}, 5_000)
  end
`
      : `
  defp transmit(:rabbitmq, conn, address, json) do
    call_broker(conn, {:publish, address, json}, 5_000)
  end
`
    : ""
}${
  hasKafka
    ? `
  defp transmit(:kafka, conn, address, key, json) do
    call_broker(conn, {:publish, address, key, json}, 30_000)
  end
`
    : ""
}${
  hasRabbit || hasKafka
    ? `
  # The broker process answers {:error, reason} for a failed publish; a dead or
  # unresponsive broker process exits the call.  Both surface as one exception
  # the outbox relay backs off on.
  defp call_broker(conn, message, timeout) do
    case GenServer.call(conn, message, timeout) do
      :ok -> :ok
      {:error, reason} -> raise ${appModule}.Platform.BrokerUnavailable, reason: reason
    end
  catch
    :exit, reason -> raise ${appModule}.Platform.BrokerUnavailable, reason: reason
  end
`
    : ""
}
${encodeClauses.join("\n\n")}

${decodeClauses.join("\n\n")}

  def decode(_type, _data), do: nil
end
`,
  );

  const children = [...connByEnv.entries()].map(([envVar, conn]) =>
    transportByEnv.get(envVar) === "rabbitmq"
      ? `      Supervisor.child_spec({${appModule}.Platform.ChannelBroker, [env_var: ${JSON.stringify(envVar)}, name: ${conn}]}, id: ${conn})`
      : transportByEnv.get(envVar) === "kafka"
        ? `      Supervisor.child_spec({${appModule}.Platform.KafkaBroker, [env_var: ${JSON.stringify(envVar)}, name: ${conn}]}, id: ${conn})`
        : `      Supervisor.child_spec({Redix, {System.fetch_env!(${JSON.stringify(envVar)}), [name: ${conn}]}}, id: ${conn})`,
  );

  if (hasKafka) {
    files.set(
      platformFile(appName, "KafkaBroker"),
      `# Auto-generated.  Kafka publisher process (channels.md) — holds one
# :brod client per broker URL, idempotently
# creates each topic before the first publish (3 partitions / rf 1, the
# compose sidecar's defaults; an existing topic keeps its own shape), and
# publishes with the partition key (\`${DELIVERY_ENVELOPE.attr.partitionKey}\` ?? envelope id) through
# brod's :hash partitioner so one aggregate's events keep order.  brod
# (Apache 2.0) is Klarna's plain Erlang kafka client — the Redix/amqp
# plain-driver choice.
defmodule ${appModule}.Platform.KafkaBroker do
  use GenServer

  def start_link(opts) do
    GenServer.start_link(__MODULE__, {System.fetch_env!(opts[:env_var]), opts[:name]},
      name: opts[:name]
    )
  end

  @impl true
  def init({url, name}) do
    {endpoints, conn_config} = parse(url)

    {:ok,
     %{
       endpoints: endpoints,
       conn_config: conn_config,
       client: :"#{name}_client",
       started: false,
       ensured: MapSet.new()
     }}
  end

  @impl true
  def handle_call({:publish, address, key, json}, _from, state) do
    state = ensure_client(state)
    state = ensure_topic(state, address)

    case :brod.produce_sync(state.client, address, :hash, key, json) do
      :ok -> {:reply, :ok, state}
      {:error, reason} -> {:reply, {:error, reason}, state}
    end
  rescue
    error -> {:reply, {:error, error}, state}
  catch
    :exit, reason -> {:reply, {:error, reason}, state}
  end

  defp ensure_client(%{started: false} = state) do
    case :brod.start_client(
           state.endpoints,
           state.client,
           [auto_start_producers: true] ++ state.conn_config
         ) do
      :ok -> %{state | started: true}
      {:error, {:already_started, _}} -> %{state | started: true}
      {:error, reason} -> raise "kafka client not started: #{inspect(reason)}"
    end
  end

  defp ensure_client(state), do: state

  defp ensure_topic(state, address) do
    if MapSet.member?(state.ensured, address) do
      state
    else
      # Tolerant create: :topic_already_exists (or any transient error the
      # subsequent produce would surface anyway) leaves the topic as-is.
      _ =
        :brod.create_topics(
          state.endpoints,
          [%{name: address, num_partitions: 3, replication_factor: 1, assignments: [], configs: []}],
          %{timeout: 15_000},
          state.conn_config
        )

      %{state | ensured: MapSet.put(state.ensured, address)}
    end
  end

  @doc """
  kafka://user:pass@host:port[,host2] -> {endpoints, conn_config}.

  Userinfo (when present) becomes SASL/PLAIN; a
  credential-less URL keeps the empty config -- plain PLAINTEXT, the
  pre-auth contract.
  """
  def parse(url) do
    bare = String.replace_prefix(url, "kafka://", "")

    {creds, hosts} =
      case String.split(bare, "@", parts: 2) do
        [c, h] -> {c, h}
        [h] -> {nil, h}
      end

    endpoints =
      hosts
      |> String.split(",")
      |> Enum.map(fn hostport ->
        [host, port] = String.split(hostport, ":")
        {String.to_charlist(host), String.to_integer(port)}
      end)

    conn_config =
      case creds && String.split(creds, ":", parts: 2) do
        [user, pass] -> [sasl: {:plain, URI.decode(user), URI.decode(pass)}]
        _ -> []
      end

    {endpoints, conn_config}
  end
end
`,
    );
  }

  if (hasRabbit) {
    files.set(
      platformFile(appName, "ChannelBroker"),
      `# Auto-generated.  RabbitMQ publisher process (channels.md) — holds one
# AMQP connection + channel per broker URL and
# publishes envelopes onto the durable per-address fanout exchange.  The
# hex \`amqp\` client (MIT) wraps the official RabbitMQ Erlang client.
defmodule ${appModule}.Platform.ChannelBroker do
  use GenServer

  def start_link(opts) do
    GenServer.start_link(__MODULE__, System.fetch_env!(opts[:env_var]), name: opts[:name])
  end

  @impl true
  def init(url) do
    # The AMQP connection is linked to this process; trapping exits turns its
    # death into a message handled below instead of taking this process down.
    Process.flag(:trap_exit, true)
    {:ok, %{url: url, conn: nil, chan: nil, declared: MapSet.new()}}
  end

  # An unreachable broker, a refused declare or a dead channel answers
  # {:error, reason} and resets the connection state, so the next publish
  # reconnects; the caller (the outbox relay) backs off and retries.
  @impl true
  def handle_call({:publish, address, payload}, _from, state) do
    with {:ok, state} <- ensure_channel(state),
         {:ok, state} <- ensure_exchange(state, address),
         :ok <-
           AMQP.Basic.publish(state.chan, address, "", payload,
             persistent: true,
             content_type: "application/json"
           ) do
      {:reply, :ok, state}
    else
      {:error, reason} -> {:reply, {:error, reason}, reset(state)}
      other -> {:reply, {:error, other}, reset(state)}
    end
  catch
    kind, reason -> {:reply, {:error, {kind, reason}}, reset(state)}
  end

  @impl true
  def handle_info({:EXIT, _pid, _reason}, state), do: {:noreply, reset(state)}
  def handle_info(_message, state), do: {:noreply, state}

  defp ensure_channel(%{chan: nil, url: url} = state) do
    with {:ok, conn} <- AMQP.Connection.open(url),
         {:ok, chan} <- AMQP.Channel.open(conn) do
      {:ok, %{state | conn: conn, chan: chan}}
    end
  end

  defp ensure_channel(state), do: {:ok, state}

  defp ensure_exchange(state, address) do
    if MapSet.member?(state.declared, address) do
      {:ok, state}
    else
      with :ok <- AMQP.Exchange.declare(state.chan, address, :fanout, durable: true) do
        {:ok, %{state | declared: MapSet.put(state.declared, address)}}
      end
    end
  end

  defp reset(%{conn: nil} = state), do: %{state | chan: nil, declared: MapSet.new()}

  defp reset(%{conn: conn} = state) do
    try do
      AMQP.Connection.close(conn)
    catch
      _, _ -> :ok
    end

    %{state | conn: nil, chan: nil, declared: MapSet.new()}
  end
end
`,
    );
  }

  if (opts.durableBroker) {
    files.set(
      platformFile(appName, "LoomOutbox"),
      `# Auto-generated.  One owed durable event (docs/channels.md):
# written by \`${appModule}.Platform.Channels.dispatch/2\` inside the caller's Repo
# transaction (an aggregate-writing emit site opens one around persist+dispatch,
# so the row commits with the state change), drained by
# \`${appModule}.Platform.OutboxRelay\`.
# Maps the shared ${RUNTIME_TABLES.outbox} table the module migrations own.
defmodule ${appModule}.Platform.LoomOutbox do
  use Ecto.Schema

  @primary_key {:id, :binary_id, autogenerate: true}
  schema "${RUNTIME_TABLES.outbox}" do
    field :occurred_at, ${exLogInstantType()}
    field :type, :string
    field :payload, :map
    field :dispatched_at, ${exLogInstantType()}
    field :attempts, :integer, default: 0
    field :dead_at, ${exLogInstantType()}
  end
end
`,
    );
    files.set(
      platformFile(appName, "OutboxRelay"),
      `# Auto-generated.  Transactional-outbox relay:
# drains pending ${RUNTIME_TABLES.outbox} rows in occurred_at order and publishes
# them to the broker at-least-once — the envelope carries the row id, the
# consumer-side idempotency key.
${elixirOutboxRelayModule(
  appModule,
  "OutboxRelay",
  `    ${appModule}.Platform.Channels.publish_from_relay(row.type, row.payload, row.id)`,
  true,
  opts.localOutbox ? [...durableRouting.keys()] : undefined,
)}`,
    );
    children.push(`      ${appModule}.Platform.OutboxRelay`);
  }

  if (routes.length > 0) {
    // The envelope id (the producer's outbox row id) rides in as the delivery
    // id: every consumer that claims in the inbox claims it, so a redelivery
    // applies once.  Every consumed event overwrites it before route/1, so no
    // stale id leaks across messages on the consumer process.
    const markEvLine = (indent: number): string =>
      (opts.parksEventId ?? opts.durableBroker)
        ? `${" ".repeat(indent)}Process.put(:${RT.eventId}, envelope["id"])\n`
        : "";
    const consumedLog = renderPhoenixLogCall("channelConsumed", [
      { name: "address", valueExpr: "address" },
      { name: "type", valueExpr: `envelope["type"]` },
      { name: "id", valueExpr: `envelope["id"]` },
    ]);
    const failedLog = renderPhoenixLogCall("channelConsumeFailed", [
      { name: "address", valueExpr: "address" },
      { name: "error", valueExpr: "inspect(error)" },
    ]);
    const routeClauses = routes.map((r) => {
      const calls = r.dispatchers.map((d) => `    ${d}.dispatch(ev)`);
      return `  defp route(%${areaNamespace(r.eventCtxModule, "events")}.${upperFirst(r.event)}{} = ev) do\n${calls.join("\n")}\n    :ok\n  end`;
    });
    // Redis: every wired address is subscribed over one Redix.PubSub per
    // connection URL env var (broadcast — every replica receives).
    const redisEnvSubs = new Map<string, string[]>();
    for (const b of unique) {
      if (b.transport !== "redis") continue;
      const list = redisEnvSubs.get(b.envVar) ?? [];
      if (!list.includes(b.address)) list.push(b.address);
      redisEnvSubs.set(b.envVar, list);
    }
    const redisSubscribeLines = [...redisEnvSubs.entries()].flatMap(([envVar, addresses]) => [
      `    {:ok, pubsub_${connByEnv.get(envVar)?.slice(1)}} = Redix.PubSub.start_link(System.fetch_env!(${JSON.stringify(envVar)}))`,
      ...addresses.map(
        (a) =>
          `    {:ok, _ref} = Redix.PubSub.subscribe(pubsub_${connByEnv.get(envVar)?.slice(1)}, ${JSON.stringify(a)}, self())`,
      ),
    ]);
    // Rabbit: one connection/channel per env var; one durable queue per
    // wired binding — the queue name IS the consumer group (design §4):
    // replicas of this deployable share it and compete, other deployables
    // bind their own queue to the same fanout exchange.
    const rabbitEnvBindings = new Map<string, { address: string; queue: string }[]>();
    for (const b of unique) {
      if (b.transport !== "rabbitmq") continue;
      const list = rabbitEnvBindings.get(b.envVar) ?? [];
      if (!list.some((x) => x.queue === b.group)) list.push({ address: b.address, queue: b.group });
      rabbitEnvBindings.set(b.envVar, list);
    }
    const rabbitConsumeLines = [...rabbitEnvBindings.entries()].map(
      ([envVar, bs]) =>
        `    state = rabbit_connect(state, ${JSON.stringify(envVar)}, [${bs.map((x) => `{${JSON.stringify(x.address)}, ${JSON.stringify(x.queue)}}`).join(", ")}], 0)`,
    );
    // Kafka: one brod group subscriber per wired binding — the group id
    // realises broadcast ACROSS deployables and competition WITHIN one
    // (design §4); each gets its own subscriber-side brod client.
    const kafkaEnvBindings = new Map<
      string,
      { address: string; group: string; earliest: boolean }[]
    >();
    for (const b of unique) {
      if (b.transport !== "kafka") continue;
      const list = kafkaEnvBindings.get(b.envVar) ?? [];
      if (!list.some((x) => x.group === b.group))
        list.push({
          address: b.address,
          group: b.group,
          earliest: brokerStartPosition(b) === "earliest",
        });
      kafkaEnvBindings.set(b.envVar, list);
    }
    let kafkaSub = 0;
    const kafkaConsumeLines = [...kafkaEnvBindings.entries()].flatMap(([envVar, bs]) =>
      bs.map(
        (x) =>
          `    {:ok, _} = ${appModule}.Platform.KafkaConsumer.start(${JSON.stringify(envVar)}, :loom_kafka_sub_${kafkaSub++}, ${JSON.stringify(x.address)}, ${JSON.stringify(x.group)}, ${x.earliest ? ":earliest" : ":latest"})`,
      ),
    );
    const hasRabbitConsumer = rabbitEnvBindings.size > 0;
    const hasRedisConsumer = redisEnvSubs.size > 0;
    const hasKafkaConsumer = kafkaEnvBindings.size > 0;
    const initBody = hasRabbitConsumer
      ? [
          "    state = %{}",
          ...redisSubscribeLines,
          ...rabbitConsumeLines,
          ...kafkaConsumeLines,
          "    {:ok, state}",
        ].join("\n")
      : [...redisSubscribeLines, ...kafkaConsumeLines, "    {:ok, %{}}"].join("\n");
    const headerDesc = hasRabbitConsumer
      ? `# Subscribes every wired address (Redix.PubSub for redis broadcast;
# a durable competing queue over the hex \`amqp\` client for rabbitmq —
# design §4: manual ack, bounded \`${RUNTIME_HEADERS.deliveryAttempts}\` retry, DLX \`${topo.deadLetterExchange}\`
# → \`${topo.deadLetterQueuePrefix}<address>\` parking) and feeds decoded`
      : hasKafkaConsumer
        ? `# Subscribes every wired address (a brod group subscriber per kafka
# binding — the deployable's group competes within and broadcasts across
# deployables; design §4 dead-letter v1 parks onto \`<address>.dlq\`) and
# feeds decoded`
        : `# Subscribes every wired address over Redix.PubSub and feeds decoded`;

    const redisClauses = hasRedisConsumer
      ? `  def handle_info({:redix_pubsub, _pid, _ref, :subscribed, _meta}, state), do: {:noreply, state}

  # Redix.PubSub redials and resubscribes on its own after the server drops
  # (it reports :subscribed again); the consumer only has to outlive the gap.
  def handle_info({:redix_pubsub, _pid, _ref, :disconnected, _meta}, state), do: {:noreply, state}

  def handle_info(
        {:redix_pubsub, _pid, _ref, :message, %{channel: address, payload: payload}},
        state
      ) do
    with {:ok, envelope} <- Jason.decode(payload),
         bare = envelope["type"] |> String.split(".") |> List.last(),
         ev when not is_nil(ev) <- ${appModule}.Platform.Channels.decode(bare, envelope["data"] || %{}) do
${markEvLine(6)}      ${asOrigin("route(ev)")}
      ${consumedLog}
    end

    {:noreply, state}
  rescue
    error ->
      ${failedLog}
      {:noreply, state}
  catch
    kind, reason ->
      error = {kind, reason}
      ${failedLog}
      {:noreply, state}
  end
`
      : "";
    const malformedLog = renderPhoenixLogCall("channelDeadLettered", [
      { name: "address", valueExpr: "address" },
      { name: "error", valueExpr: `"malformed envelope"` },
    ]);
    const parkedLog = renderPhoenixLogCall("channelDeadLettered", [
      { name: "address", valueExpr: "address" },
      { name: "type", valueExpr: `envelope["type"]` },
      { name: "id", valueExpr: `envelope["id"]` },
      { name: "attempts", valueExpr: "attempts" },
      { name: "error", valueExpr: "inspect(error)" },
    ]);
    const reconnectedLog = renderPhoenixLogCall("channelReconnected", [
      { name: "transport", valueExpr: `"rabbitmq"` },
      { name: "attempts", valueExpr: "attempt" },
    ]);
    const rabbitClauses = hasRabbitConsumer
      ? `  def handle_info({:basic_consume_ok, _meta}, state), do: {:noreply, state}

  def handle_info({:basic_deliver, payload, meta}, state) do
    {address, queue, chan} = Map.fetch!(state, meta.consumer_tag)
    handle_delivery(payload, meta, address, queue, chan)
    {:noreply, state}
  end

  # The broker dropped the connection: forget its consumers and redial.
  def handle_info({:DOWN, ref, :process, pid, _reason}, state) do
    case Map.pop(state, {:rabbit_conn, ref}) do
      {nil, state} ->
        {:noreply, state}

      {{env, bindings}, state} ->
        state = Map.reject(state, &consumer_on?(&1, pid))
        {:noreply, rabbit_retry(state, env, bindings, 1)}
    end
  end

  def handle_info({:rabbit_reconnect, env, bindings, attempt}, state),
    do: {:noreply, rabbit_connect(state, env, bindings, attempt)}

  # The broker cancelled a consumer (its queue was deleted): close the
  # connection, and the :DOWN above redials and re-declares the topology.
  def handle_info({:basic_cancel, %{consumer_tag: tag}}, state) do
    case Map.get(state, tag) do
      {_address, _queue, chan} -> safe_close(chan.conn)
      _ -> :ok
    end

    {:noreply, state}
  end

  def handle_info(_message, state), do: {:noreply, state}
`
      : "";
    const rabbitHelpers = hasRabbitConsumer
      ? `
  # One connection per broker URL, monitored: a drop redials with capped
  # exponential backoff and re-attaches every binding on it.  \`attempt\` is
  # 0 at boot, and counts redials after that.
  defp rabbit_connect(state, env, bindings, attempt) do
    case AMQP.Connection.open(System.fetch_env!(env)) do
      {:ok, conn} ->
        try do
          {:ok, chan} = AMQP.Channel.open(conn)
          :ok = AMQP.Basic.qos(chan, prefetch_count: 1)

          state =
            Enum.reduce(bindings, state, fn {address, queue}, acc ->
              Map.merge(acc, consume(chan, address, queue))
            end)

          ref = Process.monitor(conn.pid)

          if attempt > 0 do
            ${reconnectedLog}
          end

          Map.put(state, {:rabbit_conn, ref}, {env, bindings})
        rescue
          _ ->
            safe_close(conn)
            rabbit_retry(state, env, bindings, attempt + 1)
        catch
          _, _ ->
            safe_close(conn)
            rabbit_retry(state, env, bindings, attempt + 1)
        end

      _ ->
        rabbit_retry(state, env, bindings, attempt + 1)
    end
  end

  defp rabbit_retry(state, env, bindings, attempt) do
    delay = min(@reconnect_base_ms * Integer.pow(2, attempt - 1), @reconnect_max_ms)
    Process.send_after(self(), {:rabbit_reconnect, env, bindings, attempt}, delay)
    state
  end

  defp consumer_on?({_tag, {_address, _queue, %AMQP.Channel{conn: %{pid: pid}}}}, pid), do: true
  defp consumer_on?(_entry, _pid), do: false

  defp safe_close(conn) do
    AMQP.Connection.close(conn)
  catch
    _, _ -> :ok
  end

  # Design §4 topology: durable fanout exchange per address; failed
  # deliveries dead-letter through \`${topo.deadLetterExchange}\` into \`${topo.deadLetterQueuePrefix}<address>\`
  # (parked, not lost).
  defp consume(chan, address, queue) do
    :ok = AMQP.Exchange.declare(chan, address, :fanout, durable: true)
    :ok = AMQP.Exchange.declare(chan, "${topo.deadLetterExchange}", :direct, durable: true)
    {:ok, _} = AMQP.Queue.declare(chan, "${topo.deadLetterQueuePrefix}" <> address, durable: true)
    :ok = AMQP.Queue.bind(chan, "${topo.deadLetterQueuePrefix}" <> address, "${topo.deadLetterExchange}", routing_key: address)

    {:ok, _} =
      AMQP.Queue.declare(chan, queue,
        durable: true,
        arguments: [
          {"x-dead-letter-exchange", :longstr, "${topo.deadLetterExchange}"},
          {"x-dead-letter-routing-key", :longstr, address}
        ]
      )

    :ok = AMQP.Queue.bind(chan, queue, address)
    # The retry route: \`${topo.deadLetterExchange}\` hands a message published under
    # \`${topo.retryPrefix}<queue>\` back to this queue (the broker ACL grants
    # \`${topo.deadLetterExchange}\`, not the default exchange).
    :ok = AMQP.Queue.bind(chan, queue, "${topo.deadLetterExchange}", routing_key: "${topo.retryPrefix}" <> queue)
    {:ok, tag} = AMQP.Basic.consume(chan, queue)
    %{tag => {address, queue, chan}}
  end

  defp handle_delivery(payload, meta, address, queue, chan) do
    case decode_payload(payload) do
      {:ok, envelope, ev} ->
        deliver(envelope, ev, meta, address, queue, chan, payload)

      :malformed ->
        # Malformed body: no retry can fix it — reject without requeue
        # routes through the queue's DLX into the DLQ.
        :ok = AMQP.Basic.reject(chan, meta.delivery_tag, requeue: false)
        ${malformedLog}
    end
  end

  defp decode_payload(payload) do
    with {:ok, envelope} <- Jason.decode(payload),
         type when is_binary(type) <- envelope["type"],
         bare = type |> String.split(".") |> List.last(),
         ev when not is_nil(ev) <- ${appModule}.Platform.Channels.decode(bare, envelope["data"] || %{}) do
      {:ok, envelope, ev}
    else
      _ -> :malformed
    end
  end

  defp deliver(envelope, ev, meta, address, queue, chan, payload) do
${markEvLine(4)}    ${asOrigin("route(ev)")}
    ${consumedLog}
    :ok = AMQP.Basic.ack(chan, meta.delivery_tag)
  rescue
    error -> retry_or_park(error, envelope, meta, address, queue, chan, payload)
  catch
    # A reactor that throws (a failed precondition) or exits fails the
    # delivery exactly like one that raises.
    kind, reason -> retry_or_park({kind, reason}, envelope, meta, address, queue, chan, payload)
  end

  defp retry_or_park(error, envelope, meta, address, queue, chan, payload) do
    attempts = attempts_from(meta.headers)

    if attempts >= @max_attempts do
      # Parked, not lost: the DLX routes it into the DLQ.
      :ok = AMQP.Basic.reject(chan, meta.delivery_tag, requeue: false)
      ${parkedLog}
    else
      # Bounded retry: republish with the attempt header and ack the
      # original (immediate nack-requeue would hot-loop).
      :ok =
        AMQP.Basic.publish(chan, "${topo.deadLetterExchange}", "${topo.retryPrefix}" <> queue, payload,
          persistent: true,
          content_type: "application/json",
          headers: retry_headers(meta.headers, attempts)
        )

      :ok = AMQP.Basic.ack(chan, meta.delivery_tag)
    end
  end

  defp attempts_from(:undefined), do: 1

  defp attempts_from(headers) do
    case List.keyfind(headers, "${RUNTIME_HEADERS.deliveryAttempts}", 0) do
      {_, _, n} -> n + 1
      nil -> 1
    end
  end

  defp retry_headers(:undefined, attempts), do: [{"${RUNTIME_HEADERS.deliveryAttempts}", :long, attempts}]

  defp retry_headers(headers, attempts) do
    List.keydelete(headers, "${RUNTIME_HEADERS.deliveryAttempts}", 0) ++ [{"${RUNTIME_HEADERS.deliveryAttempts}", :long, attempts}]
  end
`
      : "";
    files.set(
      platformFile(appName, "ChannelConsumer"),
      `# Auto-generated.  Broker channel consumer (channels.md).
#
${headerDesc}
# envelopes into the SAME local \`<Ctx>.Dispatcher\` reactors use for local
# events — never back through the \`Channels\` tee, so a consumed event
# cannot re-publish itself (reactor re-emits still tee, so choreography
# chains re-enter the broker).
defmodule ${appModule}.Platform.ChannelConsumer do
  use GenServer
  require Logger
${hasRabbitConsumer ? `\n  @max_attempts ${CHANNEL_CONSUMER.maxAttempts}\n  @reconnect_base_ms ${CHANNEL_RECONNECT.baseDelayMs}\n  @reconnect_max_ms ${CHANNEL_RECONNECT.maxDelayMs}\n` : ""}
  def start_link(_opts), do: GenServer.start_link(__MODULE__, :ok, name: __MODULE__)

  @impl true
  def init(:ok) do
${initBody}
  end

${redisClauses || rabbitClauses ? `  @impl true\n${redisClauses}${redisClauses && rabbitClauses ? "\n" : ""}${rabbitClauses}\n` : ""}${routeClauses.join("\n\n")}
  defp route(_ev), do: :ok
${
  hasKafkaConsumer
    ? `
  @doc false
  def route_decoded(ev), do: route(ev)
`
    : ""
}${rabbitHelpers}end
`,
    );
    children.push(`      ${appModule}.Platform.ChannelConsumer`);

    if (hasKafkaConsumer) {
      const kafkaConsumedLog = renderPhoenixLogCall("channelConsumed", [
        { name: "address", valueExpr: "address" },
        { name: "type", valueExpr: `envelope["type"]` },
        { name: "id", valueExpr: `envelope["id"]` },
        { name: "key", valueExpr: `Map.get(envelope, "${DELIVERY_ENVELOPE.attr.partitionKey}")` },
      ]);
      const kafkaParkedLog = renderPhoenixLogCall("channelDeadLettered", [
        { name: "address", valueExpr: "address" },
        { name: "type", valueExpr: `envelope["type"]` },
        { name: "id", valueExpr: `envelope["id"]` },
        { name: "error", valueExpr: "inspect(error)" },
      ]);
      const kafkaMalformedLog = renderPhoenixLogCall("channelDeadLettered", [
        { name: "address", valueExpr: "address" },
        { name: "error", valueExpr: `"malformed envelope"` },
      ]);
      files.set(
        platformFile(appName, "KafkaConsumer"),
        `# Auto-generated.  Kafka group subscriber (channels.md) — one brod
# group subscriber per wired kafka binding.  The group id
# (\`<address>.<deployable>\`) realises broadcast ACROSS deployables (each
# group reads the whole stream independently) and competition WITHIN one
# (replicas share it).  A NEW group starts at \`begin_offset\` (D3):
# :earliest on a work-queue channel, so events published before the group's
# first join are not lost; :latest on a log channel.  A group with committed
# offsets resumes from them either way.  Offsets commit after the handler
# resolves.  Dead-letter v1: a
# failed or malformed record parks onto \`<address>.dlq\` and the offset
# advances — logged and kept, never a hot-loop.
defmodule ${appModule}.Platform.KafkaConsumer do
  @behaviour :brod_group_subscriber_v2

  require Logger
  require Record

  Record.defrecord(
    :kafka_message,
    Record.extract(:kafka_message, from_lib: "brod/include/brod.hrl")
  )

  def start(env_var, client, address, group, begin_offset) do
    {endpoints, conn_config} = ${appModule}.Platform.KafkaBroker.parse(System.fetch_env!(env_var))
    :ok = :brod.start_client(endpoints, client, [auto_start_producers: true] ++ conn_config)

    # Idempotent topic ensure — joining a group on a not-yet-produced topic
    # stalls; tolerant of :topic_already_exists.
    #
    # The DLQ topic is ensured HERE, before the client is ever asked to
    # produce to it, and that ordering is load-bearing.  brod's client
    # caches a topic it could not resolve as unknown, and that negative
    # entry outlives any short retry ladder — so if the FIRST park is what
    # creates \`<address>.dlq\`, its \`produce_sync\` fails with
    # :unknown_topic_or_partition, poisons the cache, and every subsequent
    # park fails too.  Creating it up front means the first park never
    # misses.  (park/4 keeps its create+retry fallback for a topic deleted
    # out from under a running consumer.)
    _ =
      :brod.create_topics(
        endpoints,
        [
          %{name: address, num_partitions: 3, replication_factor: 1, assignments: [], configs: []},
          %{
            name: address <> ".dlq",
            num_partitions: 3,
            replication_factor: 1,
            assignments: [],
            configs: []
          }
        ],
        %{timeout: 15_000},
        conn_config
      )

    :brod.start_link_group_subscriber_v2(%{
      client: client,
      group_id: group,
      topics: [address],
      cb_module: __MODULE__,
      init_data: %{address: address, client: client, endpoints: endpoints, conn_config: conn_config},
      # Single-message delivery: the default message_set shape would hand
      # handle_message/2 a batch record instead of a kafka_message.
      message_type: :message,
      consumer_config: [begin_offset: begin_offset],
      # Dynamic membership (broker-assigned member ids), matching every
      # other backend's driver.  brod's default derives a STATIC
      # group_instance_id from node()/pid — un-named nodes
      # (nonode@nohost) collide across replicas and fence each other out
      # of the group in a rejoin ping-pong.
      group_config: [offset_commit_policy: :commit_to_kafka_v2, group_instance_id: :null]
    })
    |> case do
      {:ok, pid} ->
        await_assignment(pid, 30_000, address)
        {:ok, pid}

      other ->
        other
    end
  end

  # Block until the group has ASSIGNED us partitions, not merely until the
  # subscriber process started.  start_link_group_subscriber_v2 returns as
  # soon as the supervision tree is up; the join happens asynchronously in
  # the group coordinator, and brod creates one worker per assigned
  # partition — so a non-empty worker map IS the assignment.
  #
  # A replica that reports ready before its join lands makes the group
  # rebalance mid-flight, and a rebalance moves partitions between
  # replicas: a partition key's events then split across two consumers,
  # breaking the same-replica ordering the key exists to give.
  #
  # Bounded, and never fatal — a broker that never assigns must not wedge
  # boot, and the subscriber keeps retrying the join either way.
  defp await_assignment(_pid, remaining_ms, address) when remaining_ms <= 0 do
    Logger.warning(
      "channel_subscribe_slow address=#{address} error=no partition assignment within 30s"
    )

    :ok
  end

  defp await_assignment(pid, remaining_ms, address) do
    workers =
      try do
        # get_workers/1 only — brod exports the 1-arity form; the 2-arity
        # timeout variant is private.  The call is a gen_server:call that
        # replies straight from the subscriber's state, and the 30s bound
        # below is what keeps the WAIT bounded, not this call.
        :brod_group_subscriber_v2.get_workers(pid)
      catch
        # The subscriber is still starting up (or died) — indistinguishable
        # from "no workers yet" for our purposes.
        _, _ -> %{}
      end

    if map_size(workers) > 0 do
      :ok
    else
      Process.sleep(200)
      await_assignment(pid, remaining_ms - 200, address)
    end
  end

  @impl :brod_group_subscriber_v2
  def init(_group_id, init_data), do: {:ok, init_data}

  @impl :brod_group_subscriber_v2
  def handle_message(msg, %{address: address, client: client} = state) do
    raw = kafka_message(msg, :value)
    key = kafka_message(msg, :key)

    case decode_payload(raw) do
      {:ok, envelope, ev} ->
        try do
${markEvLine(10)}          ${asOrigin(`${appModule}.Platform.ChannelConsumer.route_decoded(ev)`)}
          ${kafkaConsumedLog}
        rescue
          error ->
            # v1 log + park: keep the partition moving (a raw retry would
            # stall every record behind the poisoned one).
            park(client, state, key, raw)
            ${kafkaParkedLog}
        catch
          kind, reason ->
            error = {kind, reason}
            park(client, state, key, raw)
            ${kafkaParkedLog}
        end

      :malformed ->
        park(client, state, key, raw)
        ${kafkaMalformedLog}
    end

    {:ok, :commit, state}
  end

  defp decode_payload(raw) do
    with {:ok, envelope} <- Jason.decode(raw),
         type when is_binary(type) <- envelope["type"],
         bare = type |> String.split(".") |> List.last(),
         ev when not is_nil(ev) <- ${appModule}.Platform.Channels.decode(bare, envelope["data"] || %{}) do
      {:ok, envelope, ev}
    else
      _ -> :malformed
    end
  end

  defp park(client, %{address: address, endpoints: endpoints, conn_config: conn_config}, key, raw) do
    case :brod.produce_sync(client, address <> ".dlq", :hash, key || "", raw) do
      :ok ->
        :ok

      {:error, _} ->
        # First park on a fresh dlq topic can race its creation — ensure
        # it idempotently and retry once.
        _ =
          :brod.create_topics(
            endpoints,
            [
              %{
                name: address <> ".dlq",
                num_partitions: 3,
                replication_factor: 1,
                assignments: [],
                configs: []
              }
            ],
            %{timeout: 15_000},
            conn_config
          )

        # Topic creation is visible to producers only after a metadata
        # refresh — settle briefly and retry a bounded number of times.
        retry_park(client, address, key, raw, 5)
    end
  rescue
    error ->
      Logger.warning("channel_consume_failed",
        event: "channel_consume_failed",
        address: address,
        error: "dlq park failed: " <> inspect(error)
      )
  end

  defp retry_park(client, address, key, raw, attempts_left) do
    Process.sleep(1_000)

    case :brod.produce_sync(client, address <> ".dlq", :hash, key || "", raw) do
      :ok ->
        :ok

      {:error, _} when attempts_left > 1 ->
        retry_park(client, address, key, raw, attempts_left - 1)

      {:error, reason} ->
        Logger.warning("channel_consume_failed",
          event: "channel_consume_failed",
          address: address,
          error: "dlq park failed: " <> inspect(reason)
        )
    end
  end
end
`,
      );
    }
  }

  return { files, children };
}

/** `lib/<app>/platform/inbox_purge.ex`: the consumer inbox's retention purge, started
 *  at boot wherever the deployable carries the inbox.  Same window and
 *  interval as the outbox relay's purge. */
export function emitElixirInboxPurge(appName: string, appModule: string): ElixirChannelFiles {
  const purgeErrorLog = renderPhoenixLogCall("outboxRelayError", [
    { name: "error", valueExpr: "inspect(error)" },
  ]);
  const content = `# Auto-generated.
defmodule ${appModule}.Platform.InboxPurge do
  @moduledoc "Purges consumer-inbox claims older than the outbox retention window."
  use GenServer
  require Logger

  @purge_interval_ms ${OUTBOX_PURGE_INTERVAL_SECONDS * 1000}
  @default_retention_days ${OUTBOX_RETENTION_DEFAULT_DAYS}

  def start_link(_opts), do: GenServer.start_link(__MODULE__, :ok, name: __MODULE__)

  @impl true
  def init(:ok) do
    # A start prunes at once, so a restart never waits a whole interval.
    send(self(), :purge)
    {:ok, %{}}
  end

  @impl true
  def handle_info(:purge, state) do
    purge()
    Process.send_after(self(), :purge, @purge_interval_ms)
    {:noreply, state}
  end

  @doc "One purge pass: deletes the claims no redelivery can still need."
  def purge do
    cutoff = DateTime.add(DateTime.utc_now(), -retention_days() * 86_400, :second)
    ${appModule}.Repo.query!(${JSON.stringify(inboxPurgeSql("$1", FROZEN_SYSTEM_TABLES))}, [cutoff])
  rescue
    error ->
      ${purgeErrorLog}
  end

  defp retention_days do
    case Integer.parse(System.get_env(${JSON.stringify(OUTBOX_RETENTION_ENV)}) || "") do
      {days, ""} when days > 0 -> days
      _ -> @default_retention_days
    end
  end
end
`;
  return {
    files: new Map([[platformFile(appName, "InboxPurge"), content]]),
    children: [`      ${appModule}.Platform.InboxPurge`],
  };
}
