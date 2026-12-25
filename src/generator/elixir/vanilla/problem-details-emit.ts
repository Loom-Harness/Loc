import { WIRE_REJECTION_CLASSES, wireParams } from "../../../ir/util/wire-policy.js";
import { ELIXIR_RUNTIME as RT } from "../../_symbols/plan.js";
import type { ElixirHelperUses } from "./helper-uses.js";
// ---------------------------------------------------------------------------
// Vanilla ProblemDetails — `lib/<app>_web/problem_details.ex`.
// vanilla-foundation-tdd-plan.md (exception-less alignment).
//
// RFC-7807 envelope — `about:blank` type, camelCased JSON pointers in
// `errors[]`, `Validation failed` title, `application/problem+json` content
// type, `x-request-id` header propagation — taking an `Ecto.Changeset` as the
// validation input.  Byte-for-byte identical to the other backends' envelope,
// so the frontend ACL's `applyServerErrors` consumes it identically.
// ---------------------------------------------------------------------------

import type { TypeIR } from "../../../ir/types/loom-ir.js";
import { wireTypeInfo } from "../../../ir/types/wire-types.js";
import { CONSTANT_FORBIDDEN_DETAIL } from "../../../ir/util/denial-detail.js";
import { elixirString } from "../../../util/naming.js";
import { renderPhoenixDomainFault, renderPhoenixLogCall } from "../../_obs/render-phoenix.js";
import { webPlatformModule } from "../layout.js";
import {
  exCode,
  exFieldCode,
  exFieldMessage,
  exFixedDetail,
  exIngressGuardClauses,
  exLit,
  exMissingSuffix,
  exRejectionAt,
  exSentence,
  type StrictIngressField,
} from "../wire-policy-ex.js";

export function renderVanillaProblemDetailsModule(
  appModule: string,
  hasUniqueKeys = false,
  hasVersioned = false,
  /** Resolved HTTP status for the `unique (...)` breach (`UniquenessConflict`)
   *  and the optimistic-/event-store concurrency conflict (`ConcurrencyConflict`)
   *  — 409 by default, or the api's `httpStatus <Conflict> -> <Code>` override
   *  (M-T3.4a).  Baked into the emitted responders so the runtime status moves
   *  in lockstep with the OpenAPI declaration.  Both default to 409, so an
   *  override-free app stays byte-identical. */
  uniquenessStatus = 409,
  concurrencyStatus = 409,
  /** Resolved HTTP status for the `NotFound` rung — 404 by default, or the api's
   *  `httpStatus NotFound -> <Code>` override (M-T5.20).  `not_found_response/3`
   *  is the SHARED 404 responder every controller delegates to, so resolving it
   *  here is what stops a remap from moving the per-controller arms while this
   *  one stayed a literal. */
  notFoundStatus = 404,
  /** Resolved statuses for the remaining rungs that reach `problem_response/4`
   *  — the `requires` authorization gate (`Forbidden`, 403 by default), the
   *  `when` state gate (`Disallowed`, 409) and the FK-restrict destroy
   *  (`ReferencedInUse`, 409).  They are not written into a response body here;
   *  they key the CATALOG-EVENT classifier below.  A literal
   *  `case status do 403 … 409 … 404` there silently reclassifies every
   *  remapped rung as `domain_error`; the defaults here are those same literal
   *  statuses. */
  forbiddenStatus = 403,
  disallowedStatus = 409,
  referencedInUseStatus = 409,
  /** True when some aggregate operation carries a WIRE-RUNG denial — a messaged
   *  `precondition` over the op's own request params, which the other four
   *  backends lift into the request validator (M-T6.20) — or a command
   *  workflow takes params (its missing-param 422, L1-E / E7).  Gates the extra
   *  `validation_errors_response/2` entry point + its private renderer, so an
   *  app without one is byte-identical (an unused `defp` is a `mix compile
   *  --warnings-as-errors` failure). */
  hasWireDenials = false,
  /** M-T5.1 — some operation body builds a constructor-carrying value object
   *  (`validate_body_value_objects/1` exists).  Carries the DOMAIN-FLOOR status
   *  + title the refusal answers with; `undefined` ⇒ byte-identical. */
  bodyValueObjects?: { status: number; title: string },
  /** M-T1.11 (c) — a NAMED rule can trip at the DOMAIN FLOOR: an invariant
   *  re-asserted after an operation body (a changeset error tagged
   *  `domain_floor`) or a precondition denying with a coded map detail.
   *  Both answer through the SAME domain-floor entry sender the body-built value
   *  object uses (the caller then passes `bodyValueObjects` too).  False ⇒
   *  byte-identical. */
  domainFloorCodes = false,
  /** True when some controller checks request values against the fact's ingress
   *  JSON types (`renderStrictParamsPlug`) — gates `type_mismatches/2`. */
  hasStrictIngress = false,
  /** Some operation persist asserts a unnamed invariant
   *  (`assert_op_invariants/1`), tagging the violation `invariant`.  It
   *  answers the DOMAIN-FLOOR rung the other four backends' operation throw
   *  answers — this status + title, the rule's generic sentence as `detail`,
   *  no `errors[]` — not the request changeset's "Validation failed".
   *  `undefined` ⇒ byte-identical. */
  opInvariants?: { status: number; title: string },
  /** The `[route segment, params.type]` pairs of the aggregates served here
   *  (`aggregateRouteTypes`): a refusal answered on one's routes carries its
   *  identity key. */
  routeTypes: readonly (readonly [string, string])[] = [],
  /** The `[constraint name, params.type]` pairs (`constraintTypeEntries`) a
   *  LiveView reads the aggregate of a persistence refusal off. */
  constraintTypes: readonly (readonly [string, string])[] = [],
  /** The status a write naming a missing reference answers with
   *  (`dangling-reference`, resolved through the api's overrides), when some
   *  aggregate can trip a reference FK; `undefined` ⇒ byte-identical. */
  danglingStatus?: number,
): string {
  const conflict409 = exRejectionAt("version-conflict", concurrencyStatus);
  // The codes whose body carries `params.type` (`wireParams`), and the
  // segment → identity-key table the request path is read against.
  const typedCodes = WIRE_REJECTION_CLASSES.filter((cls) => wireParams(cls).includes("type"))
    .map(exCode)
    .join(", ");
  const aggregateTypes = routeTypes
    .map(([seg, type]) => `${exLit(seg)} => ${exLit(type)}`)
    .join(", ");
  const unique409 = exRejectionAt("unique-conflict", uniquenessStatus);
  const notFound404 = exRejectionAt("not-found", notFoundStatus);
  const invalid422 = exRejectionAt("field-invalid", 422);
  const conflictSentence = (subject: string): string => exSentence("version-conflict", subject);
  // Ruling D4 (#20).  Every `requires` denial funnels through
  // `problem_response/4` (the `denial.ts` forbidden rung), and the classifier
  // below logs the full `detail` BEFORE the body is built — so the redaction
  // is one rebinding between the two, keyed on the same resolved forbidden
  // status the classifier keys on.
  // The server never echoes a gate's `.ddd` source: the `requires` predicate
  // stays in the log line above, and the body carries the constant detail plus
  // the `problem.forbidden` code a client localizes by — under every verifier.
  const forbiddenBodyRedaction = `
    detail = if code == ${exCode("forbidden")}, do: ${JSON.stringify(CONSTANT_FORBIDDEN_DETAIL)}, else: detail
`;
  // Optimistic-concurrency 409 (`versioned` capability, D-VERSIONED).  A stale
  // write raises `Ecto.StaleEntryError`, which the repository rescues into
  // `{:error, :conflict}`; the controller maps that onto this responder.  It
  // logs the DISTINCT `conflict` catalog event (not `disallowed`, which the
  // `unique (...)` 409 uses via `problem_response/4`) so a dashboard can tell a
  // concurrency conflict from a business-rule refusal.  Gated on `hasVersioned`
  // so a version-free app is byte-identical (strict additivity).
  const conflictFn = hasVersioned
    ? `

  @doc """
  Send a 409 ProblemDetails response for an optimistic-concurrency conflict — a
  \`versioned\` aggregate whose \`optimistic_lock\` guard found the row changed
  since the client read it (\`Ecto.StaleEntryError\`, rescued to
  \`{:error, :conflict}\`).  Logs the \`conflict\` catalog event, distinct from
  the \`unique (...)\` 409 (which logs \`disallowed\` via \`problem_response/4\`).
  The detail names the aggregate and the row (RS-40), the sentence the
  \`version-conflict\` wire-policy class owns.
  """
  def conflict_response(conn, kind, id) do
    send_conflict(conn, ${conflictSentence("#{kind} #{id}")})
  end

  @doc """
  The same 409 for a conflict that reaches a dispatcher WITHOUT its aggregate and
  row: a stale save inside a workflow / explicit-handler body surfaces as the bare
  \`{:error, :conflict}\`, which names neither.  Same status, title and
  catalog event; the detail is the generic sentence (#3838 carries the
  aggregate and id through that term so it can match the other backends').
  """
  def conflict_response(conn) do
    send_conflict(conn, ${conflictSentence("The resource")})
  end

  defp send_conflict(conn, detail) do
    ${renderPhoenixLogCall("conflict", [
      { name: "message", valueExpr: "detail" },
      { name: "status", valueExpr: `${concurrencyStatus}` },
    ])}
    ${renderPhoenixDomainFault(appModule, "conflict")}

    body =
      %{
        type: "about:blank",
        title: ${exLit(conflict409.title)},
        status: ${concurrencyStatus},
        detail: detail,
        instance: conn.request_path,
        code: ${exCode("version-conflict")}
      }
      |> put_params(%{params: params_for(${exCode("version-conflict")}, conn, "")})
      |> Jason.encode!()

    trace_id = conn |> get_resp_header("x-request-id") |> List.first("")

    conn
    |> put_resp_content_type("application/problem+json")
    |> put_resp_header("x-request-id", trace_id)
    |> send_resp(${concurrencyStatus}, body)
  end`
    : "";
  // The catalog-event classifier inside `problem_response/4`.  It keys on the
  // RESOLVED rung statuses, not on literal 403/409/404: `problem_response/4` is
  // the shared responder every denial rung funnels through, so a literal `409 ->
  // disallowed` arm reclassified EVERY remapped conflict as `domain_error` while
  // the response body itself moved correctly — the observability half of the
  // rung silently disagreeing with its own wire half, inside one backend.
  //
  // Two rungs can legitimately resolve to the SAME code (they all default to
  // 409), and a duplicate `case` clause is an unreachable-clause warning that
  // `--warnings-as-errors` rejects, so the arms are deduped FIRST-WINS in the
  // declaration order below.  With no override that collapses to exactly the
  // three literal arms this replaced (403 / 409 / 404), in that order ⇒
  // byte-identical.
  const forbiddenArm = `${renderPhoenixLogCall("forbidden", [
    { name: "message", valueExpr: "detail" },
    { name: "status", valueExpr: "status" },
  ])}
        ${renderPhoenixDomainFault(appModule, "forbidden")}`;
  const disallowedArm = `${renderPhoenixLogCall("disallowed", [
    { name: "message", valueExpr: "detail" },
    { name: "status", valueExpr: "status" },
  ])}
        ${renderPhoenixDomainFault(appModule, "disallowed")}`;
  const notFoundArm = `${renderPhoenixLogCall("notFound", [
    { name: "status", valueExpr: "status" },
  ])}
        ${renderPhoenixDomainFault(appModule, "not_found")}`;
  const seenStatuses = new Set<number>();
  const classifyArms = (
    [
      [forbiddenStatus, forbiddenArm],
      // `Disallowed`, `UniquenessConflict` and `ReferencedInUse` all classify as
      // the `disallowed` catalog event — matching the four non-elixir backends,
      // which choose the event at the THROW site (by exception class) and are
      // therefore immune to a status remap by construction.
      [disallowedStatus, disallowedArm],
      [uniquenessStatus, disallowedArm],
      [referencedInUseStatus, disallowedArm],
      [notFoundStatus, notFoundArm],
    ] as const
  )
    .filter(([status]) => {
      if (seenStatuses.has(status)) return false;
      seenStatuses.add(status);
      return true;
    })
    .map(([status, arm]) => `      ${status} ->\n        ${arm}\n`)
    .join("\n");
  const log422 = renderPhoenixLogCall("domainError", [
    { name: "message", valueExpr: exLit(invalid422.title) },
    { name: "status", valueExpr: `${invalid422.status}` },
  ]);
  // The 422 body — shared by the plain (no-`unique`) and the unique-aware forms.
  //
  // M-T5.1: a value object an operation BODY built and its own constructor
  // refused arrives as a changeset error tagged `body_value_object`.  It
  // is not a request-field failure — the body computed the value — so it answers
  // the DOMAIN-FLOOR rung the other four backends' constructor throw answers:
  // the domain-floor title/status, the message as `detail`, and ONE `errors[]`
  // entry whose pointer is `""` (the whole request; it names no member of it).
  const baseBody422 = bodyValueObjects
    ? `    case body_value_object_error(changeset) do
      nil -> send_validation_problem(conn, collect_changeset_errors(changeset, []))
      {detail, entry} -> send_body_value_object_problem(conn, detail, entry)
    end`
    : `    send_validation_problem(conn, collect_changeset_errors(changeset, []))`;
  const body422 = opInvariants
    ? `    case op_invariant_violation(changeset) do
      nil ->
${baseBody422.replace(/^/gm, "    ")}

      detail ->
        problem_response(conn, ${opInvariants.status}, ${elixirString(opInvariants.title)}, detail, ${exCode("domain-floor")})
    end`
    : baseBody422;
  // A reference FK violation (a changeset error tagged `constraint: :foreign`,
  // from the database or from reference admission) is not a field failure: it
  // answers the `dangling-reference` class body, with the addressed
  // aggregate's `params.type`, as every other backend's 23503 arm does.
  const dangling422 = exRejectionAt("dangling-reference", danglingStatus ?? 422);
  const body422Routed =
    danglingStatus === undefined
      ? body422
      : `    if dangling_reference?(changeset) do
      problem_response(conn, ${dangling422.status}, ${exLit(dangling422.title)}, ${exFixedDetail("dangling-reference")}, ${exCode("dangling-reference")})
    else
${body422.replace(/^/gm, "  ")}
    end`;
  const danglingFn =
    danglingStatus === undefined
      ? ""
      : `

  defp dangling_reference?(%Ecto.Changeset{} = changeset) do
    changeset
    |> collect_changeset_errors([])
    |> Enum.any?(&(&1.code == ${exCode("dangling-reference")}))
  end`;
  const opInvariantFn = opInvariants
    ? `

  # An invariant an operation persist re-asserted (\`assert_op_invariants/1\`)
  # is the operation's domain throw, not a request-field failure.
  defp op_invariant_violation(%Ecto.Changeset{errors: errors}) do
    Enum.find_value(errors, fn {_field, {msg, opts}} ->
      if Keyword.get(opts, :${RT.invariant}), do: msg
    end)
  end`
    : "";
  const logBodyVo = renderPhoenixLogCall("domainError", [
    { name: "message", valueExpr: "detail" },
    { name: "status", valueExpr: `${bodyValueObjects?.status ?? invalid422.status}` },
  ]);
  const bodyValueObjectFns = bodyValueObjects
    ? `

  # M-T5.1 — the first changeset error a body-built value object raised, as the
  # interpolated message (\`detail\`) plus its \`errors[]\` entry re-pointed at the
  # whole request.  \`nil\` when the changeset carries none (every other 422).
  defp body_value_object_error(%Ecto.Changeset{errors: errors}) do
    Enum.find_value(errors, fn
      {_field, {msg, opts}} = error ->
        if Keyword.get(opts, :${RT.bodyValueObject})${domainFloorCodes ? ` || Keyword.get(opts, :${RT.domainFloor})` : ""} do
          detail =
            Enum.reduce(opts, msg, fn {key, value}, acc ->
              String.replace(acc, "%{#{key}}", error_opt_to_string(value))
            end)

          {detail, Map.put(render_changeset_error(error, []), :pointer, ${domainFloorCodes ? `Keyword.get(opts, :${RT.pointer}, "")` : '""'})}
        end

      _ ->
        nil
    end)
  end

  defp send_body_value_object_problem(conn, detail, entry) do
    ${logBodyVo}
    ${renderPhoenixDomainFault(appModule, "domain_error")}

    # The body's own \`code\` (and \`params\`) is the rule's: its \`detail\` is the
    # rule's text.
    body =
      %{
        type: "about:blank",
        title: ${elixirString(bodyValueObjects.title)},
        status: ${bodyValueObjects.status},
        detail: detail,
        instance: conn.request_path,
        code: entry.code,
        errors: [entry]
      }
      |> put_params(entry)
      |> Jason.encode!()

    trace_id = conn |> get_resp_header("x-request-id") |> List.first("")

    conn
    |> put_resp_content_type("application/problem+json")
    |> put_resp_header("x-request-id", trace_id)
    |> send_resp(${bodyValueObjects.status}, body)
  end`
    : "";
  // The one §3.2 `errors[]` 422 SENDER.  Both rungs that produce this body pass
  // through it — the changeset path above and, when the app has one, the
  // wire-translatable `precondition` path below (M-T6.20) — so the two can never
  // drift into different titles / details / log events.
  // The request-ingress check (D-NUMERIC-INGRESS-STRICT).  Ecto's `cast/3`
  // coerces across JSON types — `"5"` becomes an `:integer`, `12.5` a
  // `:decimal`, `"true"` a `:boolean` — so a controller checks each such key's
  // RAW value against the JSON type the wire-policy fact names before the action
  // runs.  A `null` / absent key is not a type error (the required-params plug
  // owns absence).
  const strictIngressFns = hasStrictIngress
    ? `

  @doc """
  The keys of \`params\` whose value is not the JSON type the contract names
  (\`fields\` is a list of \`"<key>:<number|string|boolean>"\`), as \`errors[]\`
  entries.  Ecto would coerce a string into an integer or a number into a
  decimal; the wire contract refuses both.
  """
  def type_mismatches(params, fields) when is_map(params) do
    for field <- fields,
        [key, json] <- [String.split(field, ":")],
        {:ok, value} <- [Map.fetch(params, key)],
        not is_nil(value),
        not json_type_ok?(json, value),
        do: %{pointer: "/" <> key, message: "Expected " <> json, code: ${exFieldCode("type-mismatch")}}
  end

  @doc "Send the 422 for the keys \`type_mismatches/2\` found."
  def type_mismatches_response(conn, mismatches), do: send_validation_problem(conn, mismatches)

${exIngressGuardClauses()}`
    : "";
  const sendValidationProblemFn = `

  # The §3.2 \`errors[]\` 422 sender — one place, so every rung that answers the
  # WIRE-VALIDATION shape (the changeset path, and the wire-translatable
  # \`precondition\` path) emits byte-identical title / detail / envelope.

  @doc """
  The REQUIRED request keys \`params\` leaves out — absent or \`null\` — as
  \`errors[]\` entries (RS-39).  A command's controller checks them before it
  loads anything, so an empty body (which reads as \`{}\`) or a \`{}\` missing
  a parameter answers the 422 the other four backends' request validators
  answer, never the 500 a nil reaching the operation body would raise.
  """
  def missing_params(params, required) when is_map(params) do
    for key <- required, is_nil(Map.get(params, key)), do: %{pointer: "/" <> key, message: key <> ${exLit(` ${exMissingSuffix()}`)}, code: ${exFieldCode("missing")}}
  end

  @doc "Send the 422 for the keys \`missing_params/2\` found absent."
  def missing_params_response(conn, missing), do: send_validation_problem(conn, missing)
${strictIngressFns}

  defp send_validation_problem(conn, pointer_errors) do
    ${log422}
    ${renderPhoenixDomainFault(appModule, "domain_error")}

    body =
      Jason.encode!(%{
        type: "about:blank",
        title: ${exLit(invalid422.title)},
        status: ${invalid422.status},
        detail: ${exFixedDetail("field-invalid")},
        instance: conn.request_path,
        code: ${exCode("field-invalid")},
        errors: pointer_errors
      })

    trace_id = conn |> get_resp_header("x-request-id") |> List.first("")

    conn
    |> put_resp_content_type("application/problem+json")
    |> put_resp_header("x-request-id", trace_id)
    |> send_resp(${invalid422.status}, body)
  end`;
  // M-T6.20 — the wire-validation rung for a denial that never builds an
  // `Ecto.Changeset`.  On the other four backends an operation `precondition`
  // over the op's own params is lifted into the SAME wire validator the
  // invariants use, so its denial carries a pointer + the `<Ctx>.<Owner>.rule.<name>` code;
  // elixir lowers preconditions to the `ensure/2` chain, so the term arrives here
  // already shaped as the `errors[]` entry the golden expects.
  const wireErrorsFn = hasWireDenials
    ? `

  @doc """
  Send a 422 ProblemDetails carrying an EXPLICIT \`errors[]\` list — the
  wire-validation rung for a denial that never builds an \`Ecto.Changeset\`
  (a \`precondition\` over the operation's own request params,
  which the other four backends lift into the \`<Op>Request\` validator).  Each
  entry is \`%{pointer:, message:, code:}\` plus \`params:\` for a named rule; the
  \`code\` is the catalog key a client localizes by, as on the changeset path.
  """
  def validation_errors_response(conn, errors) when is_list(errors) do
    send_validation_problem(conn, Enum.map(errors, &render_wire_error/1))
  end

  # Every entry carries its catalog \`code\` — a named rule's identity key, or a
  # generic \`field.<reason>\` key — and, for a named rule, the \`params\` it read.
  defp render_wire_error(%{pointer: pointer, message: message} = entry) do
    %{pointer: pointer, message: message, code: Map.get(entry, :code, ${exFieldCode("rule")})}
    |> put_params(entry)
  end`
    : "";
  // A `unique (...)` breach surfaces as a changeset `constraint: :unique` error
  // (Ecto.Changeset.unique_constraint/3), which is a CONFLICT (409), not a 422.
  // Only emit that branch when the app declares a `unique` key, so a unique-free
  // app is byte-identical (strict additivity).
  const conflictDoc = hasUniqueKeys
    ? `

  A changeset carrying a \`unique_constraint\` error (a breached \`unique (...)\`
  domain invariant — the DB unique index raised 23505, which
  \`Ecto.Changeset.unique_constraint/3\` converted into a changeset error tagged
  \`constraint: :unique\`) is a CONFLICT, not a validation failure: it responds
  409 instead of 422 (cross-backend parity with the Hono 23505 → 409 mapping).`
    : "";
  const responseFns = hasUniqueKeys
    ? `  def validation_error_response(conn, %Ecto.Changeset{} = changeset) do
    if unique_conflict?(changeset) do
      problem_response(
        conn,
        ${uniquenessStatus},
        ${exLit(unique409.title)},
        ${exFixedDetail("unique-conflict")},
        ${exCode("unique-conflict")}
      )
    else
      validation_failed_response(conn, changeset)
    end
  end

  # A unique-constraint violation surfaces as a changeset error whose opts carry
  # \`constraint: :unique\` (added by \`Ecto.Changeset.unique_constraint/3\` when the
  # DB reports 23505).  Validation errors never carry that tag, so its presence
  # unambiguously distinguishes a 409 Conflict from a 422 validation failure.
  defp unique_conflict?(%Ecto.Changeset{errors: errors}) do
    Enum.any?(errors, fn
      {_field, {_msg, opts}} -> Keyword.get(opts, :constraint) == :unique
      _ -> false
    end)
  end

  defp validation_failed_response(conn, %Ecto.Changeset{} = changeset) do
${body422Routed}
  end`
    : `  def validation_error_response(conn, %Ecto.Changeset{} = changeset) do
${body422Routed}
  end`;
  return `# Auto-generated.  Do not edit by hand.
defmodule ${webPlatformModule(`${appModule}Web`, "ProblemDetails")} do
  @moduledoc """
  Shared RFC 7807 ProblemDetails responders for the Ecto-based
  backend.  Wire format matches the Hono (#782) / .NET (#829)
  backends byte-for-byte:
  \`application/problem+json\` content type, \`about:blank\` type,
  \`x-request-id\` trace correlation on the response header (not in
  the body), and RFC 6901 JSON pointers inside the \`errors[]\`
  extension.

  Three public entry points:

    * \`validation_error_response/2\` — emits 422 with the §3.2
      \`errors[]\` extension built from an \`Ecto.Changeset\` struct's
      \`errors\` map.  The frontend ACL's \`applyServerErrors\`
      decodes each \`{ pointer, message }\` entry to a flat RHF
      field key and calls \`setError\`.

    * \`not_found_response/3\` — 404 ProblemDetails for an absent
      record by id (the most common vanilla error).

    * \`problem_response/4\` — base ProblemDetails shape (no
      \`errors[]\`) for ad-hoc faults (403, 400, etc.).
  """

  import Plug.Conn
  require Logger

  @doc """
  Send a 422 ProblemDetails response carrying the §3.2 \`errors[]\`
  extension built from an \`Ecto.Changeset\` errors map.${conflictDoc}
  """
${responseFns}${danglingFn}${opInvariantFn}${sendValidationProblemFn}${bodyValueObjectFns}${wireErrorsFn}

  @doc """
  Send the 422 a MALFORMED path \`{id}\` earns.

  A path \`{id}\` is declared \`format: uuid\` in this app's own OpenAPI document,
  and the per-operation error matrix publishes 422 for a value that will not
  parse ("a path \`{id}\` is parsed as a uuid … and a failure answers the same 422
  the body tier does").  Ecto raises \`Ecto.Query.CastError\` out of \`Repo.get/2\`
  on a malformed \`:binary_id\`, and the app-global fault floor answers whatever
  \`Plug.Exception.status/1\` says — measured on a booted app: a 400 carrying the
  bare reason phrase, with NO \`errors[]\` and no pointer.  So the app refused a request its own spec
  says answers 422, on a rung with nothing a client can bind to.  The
  controller-edge \`validate_path_id\` plug routes it here instead, so the answer is
  the same §3.2 \`errors[]\` envelope the body tier emits (\`pointer: "/id"\`) and
  the same 422 the other four backends already answer.
  """
  def invalid_path_id_response(conn, param) do
    send_validation_problem(conn, [%{pointer: pointer_of([param]), message: ${exFieldMessage("malformed-id")}, code: ${exFieldCode("malformed-id")}}])
  end

  @doc """
  Send a 404 ProblemDetails response for a missing record.
  """
  def not_found_response(conn, kind, id) do
    problem_response(conn, ${notFoundStatus}, ${exLit(notFound404.title)}, ${exSentence("not-found", "#{kind} #{id}")}, ${exCode("not-found")})
  end

  @doc """
  Send a base ProblemDetails response (no \`errors[]\` extension) for a fault the
  framework raised: its \`code\` is read off the status.
  """
  def problem_response(conn, status, title, detail) do
    problem_response(conn, status, title, detail, framework_code(status))
  end

  @doc false
  def framework_code(404), do: ${exCode("no-route")}
  def framework_code(405), do: ${exCode("method-not-allowed")}
  def framework_code(415), do: ${exCode("unsupported-media-type")}
  def framework_code(400), do: ${exCode("malformed-body")}
  def framework_code(401), do: ${exCode("unauthenticated")}
  def framework_code(403), do: ${exCode("forbidden")}
  def framework_code(422), do: ${exCode("field-invalid")}
  def framework_code(_status), do: ${exCode("internal")}

  # A body's \`params\` member, present only when it names values.
  defp put_params(body, %{params: params}) when is_map(params) and map_size(params) > 0,
    do: Map.put(body, :params, params)

  defp put_params(body, _source), do: body

  @doc """
  Send a ProblemDetails response (no \`errors[]\` extension) answering with the
  catalog \`code\` of its rejection class.  A 500 also carries the request id as
  \`params\`, since the fault itself is never echoed.
  """${
    domainFloorCodes
      ? `
  # M-T1.11 (c) — a NAMED precondition denied at the domain floor carries its
  # detail as a map with the rule's code, pointer and the values it read: the
  # same domain-floor answer, plus the errors[] entry the wire rung carries.
  def problem_response(conn, _status, _title, %{detail: detail, code: code, pointer: pointer} = rule, _class_code) do
    entry = put_params(%{pointer: pointer, message: detail, code: code}, rule)
    send_body_value_object_problem(conn, detail, entry)
  end
`
      : ""
  }
  def problem_response(conn, status, title, detail, code) do
    # Classify the fault onto the cross-backend catalog event by status, so
    # every fault response (incl. not_found_response/3, which delegates here)
    # surfaces a structured log line matching Hono/.NET/Python. Emitted with
    # each fault's real HTTP status (not normalised).
    # Each fault also feeds domain_faults_total{kind} (via the [:<app>, :domain, :fault] event),
    # except a >=500 internal_error — that's infrastructure, not a domain fault.
    case status do
${classifyArms}
      _ when status >= 500 ->
        ${renderPhoenixLogCall("internalError", [
          { name: "error", valueExpr: "detail" },
          { name: "status", valueExpr: "status" },
        ])}

      _ ->
        ${renderPhoenixLogCall("domainError", [
          { name: "message", valueExpr: "detail" },
          { name: "status", valueExpr: "status" },
        ])}
        ${renderPhoenixDomainFault(appModule, "domain_error")}
    end
${forbiddenBodyRedaction}
    trace_id = conn |> get_resp_header("x-request-id") |> List.first("")

    body =
      %{
        type: "about:blank",
        title: title,
        status: status,
        detail: detail,
        instance: conn.request_path,
        code: code
      }
      |> put_params(%{params: params_for(code, conn, trace_id)})
      |> Jason.encode!()

    conn
    |> put_resp_content_type("application/problem+json")
    |> put_resp_header("x-request-id", trace_id)
    |> send_resp(status, body)
  end

  # The \`params\` a refusal's code carries: the request id of a 500 (the fault
  # itself is never echoed), the addressed aggregate's identity key for a
  # refusal that concerns one.
  defp params_for(${exCode("internal")}, _conn, trace_id), do: %{requestId: trace_id}
  defp params_for(code, conn, _trace_id) when code in [${typedCodes}], do: type_params(conn)
  defp params_for(_code, _conn, _trace_id), do: %{}

  # The aggregate each \`/api/<segment>\` route serves: a refusal answered for one
  # carries its identity key as \`params.type\`.
  @aggregate_types %{${aggregateTypes}}

  defp type_params(conn) do
    with ["api", segment | _] <- conn.path_info,
         {:ok, type} <- Map.fetch(@aggregate_types, segment) do
      %{type: type}
    else
      _ -> %{}
    end
  end

  @doc """
  The identity key of the aggregate whose unique index or reference FK is
  named \`name\` — what a LiveView reads the aggregate of a persistence refusal
  off — or nil.
  """
${constraintTypes.map(([name, type]) => `  def constraint_type(${exLit(name)}), do: ${exLit(type)}\n`).join("")}  def constraint_type(_name), do: nil${conflictFn}

  # ---------------------------------------------------------------------------
  # Internal helpers — Ecto.Changeset error → RFC 6901 pointer + message.
  # ---------------------------------------------------------------------------

  # Collect EVERY error a changeset tree carries, as \`%{pointer, message}\` maps
  # whose pointer names the full path to the offending field.
  #
  # \`changeset.errors\` holds the TOP LEVEL ONLY.  A \`cast_embed\` / \`cast_assoc\`
  # child (a containment part, a value-object collection row) keeps its errors on
  # its OWN changeset, parked under \`changes\`, and a collection parks a LIST of
  # them — so the flat walk this replaces answered 422 with \`errors: []\` for a
  # nested violation: a body the frontend ACL cannot bind to any control, and the
  # only one of the five backends that could not name the field it rejected
  # (.NET's \`PointerOf\`, node's \`pointerOf(issue.path)\` and python's
  # \`_pointer(loc)\` all walk the whole path).
  #
  # The parent's field — and, inside a collection, the child's INDEX — is
  # prefixed onto each child pointer, so \`/lines/0/qty\` comes out as an RFC 6901
  # pointer rather than java's \`/lines[0].qty\`.
  defp collect_changeset_errors(%Ecto.Changeset{} = changeset, prefix) do
    own =
      changeset.errors
      |> Enum.map(&render_changeset_error(&1, prefix))
      |> Enum.reject(&is_nil/1)

    own ++ Enum.flat_map(changeset.changes, &collect_nested_errors(&1, prefix))
  end

  defp collect_nested_errors({field, %Ecto.Changeset{} = child}, prefix) do
    collect_changeset_errors(child, prefix ++ [field])
  end

  defp collect_nested_errors({field, values}, prefix) when is_list(values) do
    values
    |> Enum.with_index()
    |> Enum.flat_map(fn
      {%Ecto.Changeset{} = child, index} -> collect_changeset_errors(child, prefix ++ [field, index])
      {_other, _index} -> []
    end)
  end

  defp collect_nested_errors(_change, _prefix), do: []

  # Ecto.Changeset.errors is a list of \`{field, {message, opts}}\`
  # tuples.  Convert each to the cross-backend \`%{pointer, message}\`
  # map: pointer is "/<camelizedField>" under the caller's path prefix, message
  # has the \`%{key}\` placeholders interpolated from \`opts\` (matching the
  # \`Ecto.Changeset.traverse_errors/2\` substitution).
  #
  # A VALUE OBJECT is not an embed — it persists as one jsonb \`:map\` column, so
  # its validating constructor runs under \`validate_change/3\` and there is no
  # child changeset for the walk above to find.  It therefore hands its inner
  # field path forward on the \`${RT.fieldPath}\` opt, which is spliced in here so
  # \`/sku/code\` comes out rather than the whole object's \`/sku\`.
  defp render_changeset_error({field, {msg, opts}}, prefix) do
    segments = prefix ++ [field] ++ Keyword.get(opts, :${RT.fieldPath}, [])

    # An absent required field reads the same on every backend (RS-39):
    # \`<field> is required\`, the field being the pointer's last key.
    msg =
      if Keyword.get(opts, :validation) == :required,
        do: segment_to_string(List.last(segments)) <> ${exLit(` ${exMissingSuffix()}`)},
        else: msg

    interpolated =
      Enum.reduce(opts, msg, fn {key, value}, acc ->
        String.replace(acc, "%{#{key}}", error_opt_to_string(value))
      end)

    # Every entry carries the catalog \`code\` a client localizes it by: a named
    # rule's identity key (\`${RT.msgCode}\`), a rule's generic key (\`${RT.ruleCode}\`),
    # a Loom field check's reason (\`${RT.msgCode}\`, with \`${RT.ruleParams}\`), else the
    # reason Ecto's own validation names.  \`message\` stays English.
    %{pointer: pointer_of(segments), message: interpolated, code: error_code(opts)}
    |> put_params(%{params: Keyword.get(opts, :${RT.ruleParams})})
  end

  defp render_changeset_error(_error, _prefix), do: nil

  defp error_code(opts) do
    Keyword.get(opts, :${RT.msgCode}) || Keyword.get(opts, :${RT.ruleCode}) ||
      case {Keyword.get(opts, :validation), Keyword.get(opts, :constraint)} do
        {:required, _} -> ${exFieldCode("missing")}
        {:cast, _} -> ${exFieldCode("type-mismatch")}
        # A reference naming a row that is not there (the FK constraint the
        # changeset tied to the column).
        {_, :foreign} -> ${exCode("dangling-reference")}
        _ -> ${exFieldCode("rule")}
      end
  end

  # Interpolate an Ecto error opt value into the message.  Enum.reduce above
  # evaluates this for EVERY opt (even ones whose placeholder isn't in the
  # message), and a cast/cast_assoc failure carries composite-type opts
  # (type: {:array, :string}, type: {:parameterized, ...}) that don't implement
  # String.Chars — a bare to_string/1 on the tuple raises Protocol.UndefinedError,
  # turning a 422 into a 500.  Stringify binaries / atoms / numbers directly;
  # inspect anything else.
  defp error_opt_to_string(value) when is_binary(value), do: value
  defp error_opt_to_string(value) when is_atom(value) or is_number(value), do: to_string(value)
  defp error_opt_to_string(value), do: inspect(value)

  # Build an RFC 6901 JSON pointer from a list of path segments.
  # Each atom segment is camelCased (matching the JsonCamelCase wire
  # shape the schemas emit); RFC 6901 escapes apply (\`~\` → \`~0\`,
  # \`/\` → \`~1\`).
  #
  # Every caller passes a NON-EMPTY list, so an empty-list clause would be dead
  # code — Elixir 1.18's compiler flags unreachable clauses, which
  # \`--warnings-as-errors\` rejects.
  defp pointer_of(segments) do
    encoded =
      segments
      |> Enum.map(&segment_to_string/1)
      |> Enum.map(&escape_segment/1)

    "/" <> Enum.join(encoded, "/")
  end

  defp segment_to_string(seg) when is_atom(seg), do: camelize(Atom.to_string(seg))
  defp segment_to_string(seg) when is_integer(seg), do: Integer.to_string(seg)
  defp segment_to_string(seg) when is_binary(seg), do: camelize(seg)
  defp segment_to_string(seg), do: inspect(seg)

  defp escape_segment(seg) do
    seg
    |> String.replace("~", "~0")
    |> String.replace("/", "~1")
  end

  # snake_case → camelCase (byte-for-byte the camelCase key
  # convention every backend's wire JSON uses).
  defp camelize(str) do
    case String.split(str, "_") do
      [head] -> head
      [head | rest] -> head <> Enum.map_join(rest, "", &String.capitalize/1)
    end
  end
end
`;
}

/** The controller-edge guard for a MALFORMED path `{id}`.
 *
 *  `GET /api/orders/not-a-uuid` is a WIRE-VALIDATION failure on every backend:
 *  Hono's `UuidString` param → `defaultHook`, .NET's `[FromRoute] Guid`
 *  → `InvalidModelStateResponseFactory`, java's
 *  `MethodArgumentTypeMismatchException` arm, python's `Path(pattern=…)`.  All
 *  four answer the declared 422.  Phoenix bound the raw string and handed it to
 *  `Repo.get/2`, where a malformed `:binary_id` raises `Ecto.Query.CastError`
 *  out of Ecto — so the only thing that could answer was the app-global fault
 *  floor.  Measured on a booted app, that is `400 "Bad Request"` with no
 *  `errors[]` and no pointer (`Plug.Exception.status/1` maps `CastError` to 400):
 *  the wrong rung, and a body naming no field.
 *
 *  The guard is a CONTROLLER PLUG rather than a per-action `case`: a controller
 *  gains actions over time (`show`, `delete`, `update`, each named operation,
 *  each `can_<op>`, `history`, the workflow-instance read) and a per-action
 *  guard is the one the next action's emitter forgets.  `plug/1` runs ahead of
 *  all of them, present and future, and falls through on an action whose route
 *  binds no `{id}` (`index`, `create`, every repository find).
 *
 *  It is opt-in per controller — deliberately NOT emitted into the shared
 *  `<App>Web` `controller` quote — because an api's explicit `route` list may
 *  declare a `{id}` of its own that is not an aggregate id
 *  (`explicit-handlers-emit.ts` splices any `{name}` straight through as a Plug
 *  param).  The controllers that DO opt in are exactly the ones whose `{id}`
 *  this app's own OpenAPI declares `format: uuid` (`openapi-emit.ts`
 *  `idParamSchema`): the aggregate CRUD controller, the event-sourced aggregate
 *  controller, and the workflow-instances reader.
 *
 *  @param problemDetailsAlias the alias under which the emitting controller
 *  refers to `<App>Web.Platform.ProblemDetails` (every opting controller aliases it). */
export function renderPathIdCastPlug(problemDetailsAlias = "ProblemDetails"): string {
  return `  plug :__cast_path_id

  # Refuse a malformed path \`{id}\` at the controller edge with the 422 this
  # app's OpenAPI already publishes for it, rather than letting an
  # \`Ecto.Query.CastError\` out of \`Repo.get/2\` fall to the fault floor's 400.
  defp __cast_path_id(%Plug.Conn{path_params: %{"id" => id}} = conn, _opts) when is_binary(id) do
    case Ecto.UUID.cast(id) do
      {:ok, _} -> conn
      :error -> halt(${problemDetailsAlias}.invalid_path_id_response(conn, "id"))
    end
  end

  defp __cast_path_id(conn, _opts), do: conn`;
}

/** The wire keys a command's request body MUST carry: every parameter whose
 *  type is not nullable — the same set this backend's OpenAPI request schema
 *  marks `required` (`openapi-emit.ts`) and the other four backends' request
 *  validators enforce. */
export function requiredWireParams(params: readonly { name: string; type: TypeIR }[]): string[] {
  return params.filter((p) => !wireTypeInfo(p.type, "request").isNullable).map((p) => p.name);
}

/** The controller plug that refuses a command whose body omits a required
 *  parameter (RS-39) with the 422 \`errors[]\` the other four backends'
 *  request validators answer — BEFORE the action loads anything, so the answer
 *  never depends on whether the row exists, and a nil never reaches an
 *  operation body that would raise on it (500).  One plug per controller, keyed
 *  by action, for the same reason \`__cast_path_id\` is a plug: the next action
 *  an emitter adds is covered without a per-action \`case\`.  Empty when no
 *  action requires anything, so such a controller is byte-identical.
 *
 *  @param required action name → the wire keys its body must carry. */
export function renderRequiredParamsPlug(
  required: ReadonlyMap<string, readonly string[]>,
  problemDetailsAlias = "ProblemDetails",
): string {
  const entries = [...required].filter(([, keys]) => keys.length > 0);
  if (entries.length === 0) return "";
  // `~w(...)`, not a quoted list: the mask census reads a quoted list holding a
  // masked field name as an audit-history field list, and wire keys never
  // contain whitespace.
  const map = entries.map(([action, keys]) => `${action}: ~w(${keys.join(" ")})`).join(", ");
  const actions = entries.map(([action]) => `:${action}`).join(", ");
  return `
  @required_params %{${map}}
  plug :require_command_params when action in [${actions}]

  # A command body missing a required parameter answers 422 \`errors[]\` —
  # one entry per absent key — before the action runs (RS-39).
  defp require_command_params(conn, _opts) do
    required = Map.fetch!(@required_params, action_name(conn))

    case ${problemDetailsAlias}.missing_params(conn.params, required) do
      [] -> conn
      missing -> halt(${problemDetailsAlias}.missing_params_response(conn, missing))
    end
  end
`;
}

/** The controller plug of a merge-patch update (RS-47) that refuses `null` on a
 *  required member: any key may be left out (the stored value stays), but
 *  `null` removes a field, which a REQUIRED one cannot lose — answered with the
 *  422 a missing required key earns, before the action loads anything.  Empty
 *  when no action has a required member.
 *
 *  @param required action name → the required wire keys its patch may not null. */
export function renderPatchNullPlug(
  required: ReadonlyMap<string, readonly string[]>,
  problemDetailsAlias = "ProblemDetails",
): string {
  const entries = [...required].filter(([, keys]) => keys.length > 0);
  if (entries.length === 0) return "";
  const map = entries.map(([action, keys]) => `${action}: ~w(${keys.join(" ")})`).join(", ");
  const actions = entries.map(([action]) => `:${action}`).join(", ");
  return `
  @patch_required %{${map}}
  plug :refuse_null_patch_params when action in [${actions}]

  # The update body is a merge patch: a key may be left out (the stored value
  # stays), but \`null\` removes a field, and a required one cannot go.
  defp refuse_null_patch_params(conn, _opts) do
    carried =
      @patch_required
      |> Map.fetch!(action_name(conn))
      |> Enum.filter(&Map.has_key?(conn.params, &1))

    case ${problemDetailsAlias}.missing_params(conn.params, carried) do
      [] -> conn
      missing -> halt(${problemDetailsAlias}.missing_params_response(conn, missing))
    end
  end
`;
}

/** The controller plug that refuses a request value of the wrong JSON type
 *  (D-NUMERIC-INGRESS-STRICT) with the 422 `errors[]` every other backend's
 *  request validator answers — before the action runs, so Ecto's lax cast never
 *  sees the value.  One plug per controller, keyed by action, like
 *  `renderRequiredParamsPlug`.  Empty when no action has a field to check.
 *
 *  @param fields action name → the wire keys to check and their JSON types.
 *  @param uses records that the app calls `type_mismatches/2`. */
export function renderStrictParamsPlug(
  fields: ReadonlyMap<string, readonly StrictIngressField[]>,
  uses: ElixirHelperUses,
  problemDetailsAlias = "ProblemDetails",
): string {
  const entries = [...fields].filter(([, keys]) => keys.length > 0);
  if (entries.length === 0) return "";
  uses.typeMismatches = true;
  const map = entries
    .map(([action, keys]) => `${action}: ~w(${keys.map((k) => `${k.key}:${k.json}`).join(" ")})`)
    .join(", ");
  const actions = entries.map(([action]) => `:${action}`).join(", ");
  return `
  @strict_params %{${map}}
  plug :require_wire_types when action in [${actions}]

  # A body value of the wrong JSON type answers 422 \`errors[]\` — one entry per
  # offending key — before the action runs, never Ecto's coercion of it.
  defp require_wire_types(conn, _opts) do
    fields = Map.fetch!(@strict_params, action_name(conn))

    case ${problemDetailsAlias}.type_mismatches(conn.params, fields) do
      [] -> conn
      bad -> halt(${problemDetailsAlias}.type_mismatches_response(conn, bad))
    end
  end
`;
}
