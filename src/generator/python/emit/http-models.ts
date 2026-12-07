import type { BoundedContextIR, TypeIR, ValueObjectIR } from "../../../ir/types/loom-ir.js";
import { orderValueObjectsByDependency } from "../../../ir/util/reachable-types.js";
import {
  fieldCode,
  fieldFixedMessage,
  fieldValuePrefix,
  INTEGER_RANGE_PARAMS,
} from "../../../ir/util/wire-policy.js";
import { lines } from "../../../util/code-builder.js";
import { UUID_WIRE_PATTERN } from "../../../util/uuid-wire.js";
import { PY_IMPORTS, pyRef } from "../../_imports/python.js";
import { provenancedTypeMembers } from "../../_payload/provenanced-wire.js";
import { PYTHON_RUNTIME } from "../../_symbols/plan.js";
import {
  pyIntegerRange,
  pyMoneyColumnLabel,
  pyMoneyGrammar,
  pyMoneyIntegerDigits,
} from "../codec-spelling.js";
import { PYM, vWire } from "../layout.js";
import { PY, pyVoOrEnum } from "../py-symbols.js";
import { PY_CALENDAR_DATE } from "./calendar-date.js";
import {
  createFieldConstraints,
  createFieldMessageValidator,
  createModelValidator,
  withFieldConstraint,
} from "./wire-constraints.js";

// Symbols the wire-model module and the wire-typed annotations reference —
// written as `ref()` markers, so each module's import block derives from use.
const ANNOTATED = pyRef("typing", "Annotated");
const GENERIC = pyRef("typing", "Generic");
const TYPEVAR = pyRef("typing", "TypeVar");
const pyd = (n: string): string => pyRef("pydantic", n);
const BASE_MODEL = pyd("BaseModel");
const AFTER_VALIDATOR = pyd("AfterValidator");
const BEFORE_VALIDATOR = pyd("BeforeValidator");
const STRING_CONSTRAINTS = pyd("StringConstraints");
const WITH_JSON_SCHEMA = pyd("WithJsonSchema");
const STRICT_BOOL = pyd("StrictBool");
const PLAIN_SERIALIZER = pyd("PlainSerializer");
const ISO_HELPER = pyRef(PYM.dbWire, "iso");
const PYDANTIC_CUSTOM_ERROR = pyRef("pydantic_core", "PydanticCustomError");

/** A reference to one of the shared wire primitives (`UuidStr`, `Int32`, …):
 *  spelled bare inside their module itself, and imported (under `alias`, when
 *  given) everywhere else. */
function wireModelRef(name: string, alias?: string): string {
  return pyRef(PYM.httpWire, name, alias);
}

/** A reference to value object `name`'s wire model, imported from the module
 *  the layout files it in (under `alias`, when given). */
export function wireVoRef(name: string, alias?: string): string {
  return pyRef(vWire(name), name, alias);
}

// ---------------------------------------------------------------------------
// One Pydantic model per value object (a context's `schemas.py`),
// shared by request and response DTOs.  Field names are the wire keys
// verbatim (DSL camelCase): the generated DTO layer is wire-shaped, so
// no alias machinery — conversion to snake_case domain happens in the
// route handlers.  Class names are the VO names, so FastAPI's OpenAPI
// components match the other backends'.
// ---------------------------------------------------------------------------

/** Name of the shared uuid-constrained string alias emitted into
 *  `app/platform/http/wire_models.py`.  Referenced by every request-side reference
 *  (`X id`) annotation — request DTO fields, find query parameters and
 *  explicit-handler parameters alike — so the constraint and the published
 *  `format: uuid` are declared in exactly one place. */
export const PY_UUID_STR = "UuidStr";

/** Python source of the `UuidStr` alias.  `StringConstraints` supplies the
 *  VALIDATION (a failed pattern is an ordinary pydantic error, so FastAPI
 *  answers its standard 422 — the same envelope every other bad field gets),
 *  `WithJsonSchema` supplies the published SCHEMA (`{type: string, format:
 *  uuid}`) instead of the `pattern` pydantic would otherwise emit, so the
 *  spec reads identically to the other four backends'. */
const PY_UUID_STR_DEF = [
  `${PY_UUID_STR} = ${ANNOTATED}[`,
  "    str,",
  `    ${STRING_CONSTRAINTS}(pattern=r"${UUID_WIRE_PATTERN}"),`,
  `    ${WITH_JSON_SCHEMA}({"type": "string", "format": "uuid"}),`,
  "]",
];

/** Name of the shared money-format string alias emitted into
 *  `app/platform/http/wire_models.py`.  Referenced by every REQUEST-side `money`
 *  annotation, so the wire grammar is declared in exactly one place. */
export const PY_MONEY_STR = "MoneyStr";

/** Python source of the `MoneyStr` alias — the python arm of the
 *  malformed-wire-value refusal.
 *
 *  A `money` request field is a STRING on the wire and the route re-parses it
 *  with `Decimal(...)` (`pyWireToDomain`).  Unvalidated, `{"price": "12,50"}`
 *  raises `decimal.InvalidOperation` out of the handler and FastAPI answers
 *  **500** — a client error reported as a server fault, where node answers a
 *  typed 4xx and .NET answers 422 with `{pointer, message}`.  Validating at the
 *  MODEL puts the refusal
 *  where pydantic already builds that envelope: the error carries the field's
 *  own `loc`, so `errors[].pointer` is `/price` — and `/best/offer` for a
 *  value-object field — with no pointer plumbing at the raise site.
 *
 *  `AfterValidator` rather than `StringConstraints(pattern=…)` (which is what
 *  `UuidStr` above uses) for ONE reason: the message.  A pattern failure reads
 *  "String should match pattern '…'", while node's `moneySchema` and .NET's
 *  `WireFormatException` both say `Invalid decimal: "12,50"`.  The wire-golden
 *  differential compares bodies across backends, so a divergent message is a
 *  real divergence.  `PydanticCustomError` carries the text verbatim; a bare
 *  `ValueError` would prefix it with "Value error, ".
 *
 *  The regex is the `Codec` fact's grammar (`pyMoneyGrammar`) — ASCII digits,
 *  no exponent, no grouping, no leading `+`, which is exactly the grammar the
 *  `NUMERIC(19,4)` column and every other backend's parser accept. */
const PY_MONEY_STR_DEF = [
  "",
  `_MONEY_RE = ${PY.re}.compile(${pyMoneyGrammar()})`,
  "",
  "",
  "def _money_str(value: str) -> str:",
  "    if _MONEY_RE.match(value) is None:",
  "        # The context form, not an f-string: the message is a TEMPLATE, and a",
  "        # value containing braces would otherwise be re-interpreted as one.",
  `        raise ${PYDANTIC_CUSTOM_ERROR}(`,
  `            ${JSON.stringify(fieldCode("money-grammar"))}, ${JSON.stringify(`${fieldValuePrefix("money-grammar")}: {value}`)}, {"value": ${PY.json}.dumps(value), "${PYTHON_RUNTIME.ruleParamsKey}": {"value": value}}`,
  "        )",
  "    # RANGE, not format: the grammar above already passed, and what is left is",
  "    # a magnitude question the COLUMN answers.  Without this a 40-digit price",
  "    # is a well-formed decimal string a str passthrough happily forwards, so it",
  `    # reached ${pyMoneyColumnLabel()} and the DATABASE refused it — a 500 for a`,
  "    # client fault (M-T6.60 divergence 3).  Counted on the digits rather than",
  "    # computed, so a value too large to hold is never constructed.",
  `    if len(value.lstrip("-").split(".")[0].lstrip("0") or "0") > ${pyMoneyIntegerDigits()}:`,
  `        raise ${PYDANTIC_CUSTOM_ERROR}(`,
  `            ${JSON.stringify(fieldCode("money-range"))}, ${JSON.stringify(`${fieldValuePrefix("money-range")}: {value}`)}, {"value": ${PY.json}.dumps(value), "${PYTHON_RUNTIME.ruleParamsKey}": {"value": value}}`,
  "        )",
  "    return value",
  "",
  "",
  `${PY_MONEY_STR} = ${ANNOTATED}[`,
  "    str,",
  `    ${AFTER_VALIDATOR}(_money_str),`,
  `    ${WITH_JSON_SCHEMA}({"type": "string", "format": "decimal"}),`,
  "]",
];

/** Name of the shared "this is a JSON number" guard emitted into
 *  `app/platform/http/wire_models.py`, and the aliases that carry it. */
export const PY_WIRE_NUM = "WireNum";
export const PY_WIRE_INT = "WireInt";

/** Python source of the numeric-type guard + its two aliases.
 *
 *  pydantic's default LAX mode coerces across JSON types, so a body the
 *  published contract rejects was accepted: `{"amount": false}` for a field
 *  declared `{"type": "number"}` answered **201** — python's `bool` is an `int`
 *  subclass — and `{"amount": "1.5"}` went through for the same reason
 *  (schemathesis F17, F7's python half). The other four backends refuse both:
 *  zod, System.Text.Json, Jackson and Ecto all read the JSON type. Measured on a
 *  booted app before and after.
 *
 *  A `BeforeValidator` over the two offending python types, NOT
 *  `ConfigDict(strict=True)`. Strict mode is the obvious fix and it is wrong
 *  here — measured, not reasoned. Against `model_validate_json` it does exactly
 *  the right thing (refusing bool/str → number while still accepting an integer
 *  literal for a `number` and an ISO string for a `datetime`), but FastAPI does
 *  not validate the JSON: it parses the body first and validates the resulting
 *  DICT, i.e. in pydantic's PYTHON mode, where strict also refuses
 *  `str → datetime` and `str → Enum`. Turning it on made every create carrying a
 *  date-time or an enum answer 422 — `"Input should be an instance of
 *  OrderStatus"` — on input that is perfectly valid JSON.
 *
 *  The guard publishes NOTHING, exactly like `WireStr`: it tightens the server
 *  onto the schema it already emits rather than changing the schema.
 *
 *  `bool` is checked before `str` only for readability — the two are disjoint.
 *  `Decimal` and `int` pass straight through, which is what keeps this safe on
 *  the RESPONSE side of the shared value-object models: `to_wire` yields those,
 *  never a bool or a string, for a field the schema calls a number. */
const PY_WIRE_NUM_DEF = [
  "def _reject_non_number(value: object) -> object:",
  "    if isinstance(value, (bool, str)):",
  `        raise ValueError("Input should be a valid number")`,
  "    return value",
  "",
  "",
  `${PY_WIRE_NUM} = ${ANNOTATED}[float, ${BEFORE_VALIDATOR}(_reject_non_number)]`,
  `${PY_WIRE_INT} = ${ANNOTATED}[int, ${BEFORE_VALIDATOR}(_reject_non_number)]`,
];

/** Name of the shared int32-constrained alias emitted into
 *  `app/platform/http/wire_models.py`.  The twin of `UuidStr`, for the same reason: a
 *  declared `int` is an `int4` COLUMN, and both the bound and the published
 *  `format: int32` should be stated in exactly one place. */
export const PY_INT32 = "Int32";

/** Python source of the `Int32` alias.
 *
 *  A declared `int` lands in a Postgres `int4`. python published
 *  `{"type": "integer"}` with no bound and enforced none, so a value the
 *  contract permitted — measured, `qty: 9543751572142` — reached the column
 *  and answered **500** (schemathesis F11). .NET and java have always
 *  published `format: int32` and rejected the overflow at the binder; this is
 *  python catching up to them, not a new rule.
 *
 *  `_int32` supplies the VALIDATION (an out-of-range value is an ordinary
 *  pydantic error, so FastAPI answers its standard 422 — the same envelope
 *  every other bad field gets), `WithJsonSchema` supplies the published
 *  SCHEMA, so the spec reads `{"type": "integer", "format": "int32"}` exactly
 *  as .NET's and java's do.  A `PydanticCustomError`, not `Field(ge=…, le=…)`:
 *  the refusal's MESSAGE is the cross-backend `INTEGER_RANGE_MESSAGE` (RS-42),
 *  and `Field`'s would be pydantic's own "Input should be less than or equal
 *  to 2147483647".  It runs AFTER the int coercion and any declared bound, so
 *  a field whose rule states a tighter range answers that rule's sentence
 *  first — as node, which drops the int32 pair beside a declared bound, does.
 *
 *  `long` is deliberately NOT given a twin: it is a `bigint` column, and the
 *  int64 range it would declare is wider than the JSON numbers either python
 *  or node can carry exactly — a bound nothing enforces is the F21 mistake. */
const PY_INT32_CHECK_DEF = [
  "def _int32(value: int) -> int:",
  `    if not ${pyIntegerRange("int").min} <= value <= ${pyIntegerRange("int").max}:`,
  `        raise ${PYDANTIC_CUSTOM_ERROR}(${JSON.stringify(fieldCode("integer-range"))}, ${JSON.stringify(fieldFixedMessage("integer-range"))}, {"${PYTHON_RUNTIME.ruleParamsKey}": ${JSON.stringify(INTEGER_RANGE_PARAMS)}})`,
  "    return value",
  "",
  "",
];

const PY_INT32_DEF = [
  `${PY_INT32} = ${ANNOTATED}[`,
  "    int,",
  // The F17 guard rides here too: a declared `int` publishes
  // `{"type": "integer"}`, and `true` is not an integer however python spells
  // it.  Placed FIRST so it runs before the int coercion that would have
  // silently turned the bool into 0/1.
  `    ${BEFORE_VALIDATOR}(_reject_non_number),`,
  `    ${AFTER_VALIDATOR}(_int32),`,
  `    ${WITH_JSON_SCHEMA}({"type": "integer", "format": "int32"}),`,
  "]",
];

/** Name of the query/path-parameter twin of `Int32`.
 *
 *  A QUERY PARAMETER is not JSON. It reaches FastAPI as a string off the URL
 *  (`?min=6` is `"6"`, never `6`), so the F17 numeric-type guard — which
 *  refuses a `str` for a field the contract calls a number — is exactly wrong
 *  here: it turned every `find popular(min: int)` read into a 422 saying
 *  *"Input should be a valid number"* for a perfectly well-formed request.
 *  Measured on the booted behavioral app, not reasoned from the emitter.
 *
 *  The BOUND and the published `format: int32` still apply — an `int4` column
 *  is an `int4` column however the value arrives — so this alias is `Int32`
 *  minus the guard, and nothing about the published schema moves. */
export const PY_INT32_PARAM = "Int32Param";

const PY_INT32_PARAM_DEF = [
  `${PY_INT32_PARAM} = ${ANNOTATED}[`,
  "    int,",
  `    ${AFTER_VALIDATOR}(_int32),`,
  `    ${WITH_JSON_SCHEMA}({"type": "integer", "format": "int32"}),`,
  "]",
];

/** Name of the shared NUL-rejecting string alias emitted into
 *  `app/platform/http/wire_models.py`. */
export const PY_WIRE_STR = "WireStr";

/** Python source of the `WireStr` alias.
 *
 *  A declared `string` lands in a Postgres `text` column, which cannot hold
 *  U+0000: asyncpg raises `CharacterNotInRepertoireError` (22021) and the error
 *  escapes as a **500** (schemathesis F20). NUL is a legal JSON string
 *  character, so nothing upstream refuses it.
 *
 *  `AfterValidator` over an explicit predicate rather than
 *  `StringConstraints(pattern=…)`: a failed validator is an ordinary pydantic
 *  error (FastAPI's standard 422, with the field's own `loc`), and — unlike a
 *  pattern — it publishes NOTHING. That is deliberate: putting
 *  `pattern: "^[^\u0000]*$"` on every string in every schema would be a large,
 *  noisy contract change for a character no real client sends, and a server
 *  stricter than its contract is safe where the reverse (F21) is not.
 *
 *  REQUEST direction only. A response string came out of the very column that
 *  cannot hold a NUL, so re-checking it buys nothing. */
const PY_WIRE_STR_DEF = [
  "def _reject_nul(value: str) -> str:",
  '    if "\\x00" in value:',
  `        raise ValueError("must not contain a NUL character")`,
  "    return value",
  "",
  "",
  `${PY_WIRE_STR} = ${ANNOTATED}[str, ${AFTER_VALIDATOR}(_reject_nul)]`,
];

const PY_WIRE_INSTANT = "WireInstant";

/** Python source of the `WireInstant` alias — a value-object `datetime` field.
 *
 *  A value-object model is shared by request and response, so its `datetime`
 *  field parses on the way in.  On the way out the repository's `to_wire`
 *  already spelled the instant with `iso()` (RS-4 + RS-38: three fractional
 *  digits, none on a whole second), but the response model re-parses that
 *  string into a `datetime` and pydantic re-serializes it with SIX digits
 *  (`.345000Z`), so a VO instant disagreed with every other backend and with a
 *  top-level field of the same aggregate.  The serializer re-spells it through
 *  the same `iso()`; `WithJsonSchema` keeps the published schema the
 *  `date-time` string it was in both directions. */
const PY_WIRE_INSTANT_DEF = [
  `${PY_WIRE_INSTANT} = ${ANNOTATED}[`,
  `    ${PY.datetime},`,
  `    ${PLAIN_SERIALIZER}(${ISO_HELPER}, return_type=str),`,
  `    ${WITH_JSON_SCHEMA}({"type": "string", "format": "date-time"}),`,
  "]",
];

/** A value-object field's wire type: the request spelling, with every
 *  `datetime` (through `?` / `[]`) as `WireInstant`. */
function voFieldPyType(t: TypeIR, ctx: BoundedContextIR): string {
  if (t.kind === "primitive" && t.name === "datetime") return wireModelRef(PY_WIRE_INSTANT);
  if (t.kind === "optional") return `${voFieldPyType(t.inner, ctx)} | None`;
  if (t.kind === "array") return `list[${voFieldPyType(t.element, ctx)}]`;
  return wireFieldType(t, ctx, "request", "");
}

function typeHasDatetime(t: TypeIR): boolean {
  if (t.kind === "primitive") return t.name === "datetime";
  if (t.kind === "optional") return typeHasDatetime(t.inner);
  if (t.kind === "array") return typeHasDatetime(t.element);
  return false;
}

/** Pydantic field type for one wire-side value (REQUEST direction —
 *  money stays Decimal so the domain receives precise values). */
export function requestPyType(t: TypeIR, ctx: BoundedContextIR): string {
  return wireFieldType(t, ctx, "request", "Model");
}

/** Pydantic field type for the RESPONSE direction — `to_wire` already
 *  converted datetimes to ISO strings and the JSON layer serializes
 *  money as a number, so the model types match the projected dict. */
export function responsePyType(t: TypeIR, ctx: BoundedContextIR): string {
  return wireFieldType(t, ctx, "response", "Model");
}

/** Pydantic field type for a PATH or QUERY parameter.
 *
 *  A request BODY is JSON, so the value already carries a type and the F17
 *  guard can hold the server to the contract's `number`. A path/query
 *  parameter carries none: it is a substring of the URL, so `?min=6` arrives
 *  as `"6"` and the same guard refuses every well-formed read. Everything
 *  except the numeric arms is the request spelling — a `MoneyStr`, a
 *  `UuidStr` and a `WireStr` all constrain a string that arrives as a string.
 */
export function paramPyType(t: TypeIR, ctx: BoundedContextIR): string {
  return wireFieldType(t, ctx, "param", "Model");
}

function wireFieldType(
  t: TypeIR,
  ctx: BoundedContextIR,
  dir: "request" | "response" | "param",
  voSuffix: string,
): string {
  // A parameter is an INPUT, so every request-side narrowing applies to it —
  // only the numeric arms below distinguish the two.
  const inbound = dir !== "response";
  switch (t.kind) {
    case "primitive":
      switch (t.name) {
        // The declared `int` carries its int4 bound + `format: int32` through
        // the shared alias, in BOTH directions: the request needs the
        // validation, and the response needs the same published shape .NET and
        // java emit. `long` is a bigint and stays a bare `int` (see PY_INT32).
        case "int":
          return wireModelRef(dir === "param" ? PY_INT32_PARAM : PY_INT32);
        case "long":
          // No `WireInt` on a parameter: the guard it carries rejects the very
          // string a query parameter always is (see PY_INT32_PARAM). A bare
          // `int` is what this annotated before F17, and it published the same
          // `{"type": "integer"}` then as now.
          return dir === "param" ? "int" : wireModelRef(PY_WIRE_INT);
        case "decimal":
          return dir === "param" ? "float" : wireModelRef(PY_WIRE_NUM);
        case "money":
          // Money crosses the wire as its canonical decimal STRING in both
          // directions on every backend (Hono/.NET/Java/Phoenix) — the route
          // handler re-parses it into Decimal for the domain
          // (`pyWireToDomain`), and `to_wire` stringifies on the way out.
          //
          // The REQUEST side carries the format constraint: the
          // downstream `Decimal(...)` is total only for strings this alias
          // admits, so validating here is what turns a 500 into a 422.  The
          // RESPONSE side stays a bare `str` — it is OUR digits going out, the
          // constraint would never fire, and narrowing it would only publish a
          // needless schema restriction on a field clients read.
          return inbound ? wireModelRef(PY_MONEY_STR) : "str";
        // REQUEST only: the alias rejects a NUL the `text` column cannot hold
        // (F20). A response string came out of that same column.
        case "string":
          return inbound ? wireModelRef(PY_WIRE_STR) : "str";
        case "guid":
          return "str";
        // REQUEST body only: pydantic's lax bool takes `"true"`, `"yes"`, `1`,
        // which no other backend does (D-NUMERIC-INGRESS-STRICT applies to
        // every JSON type).  A query parameter arrives as the URL's text, so a
        // `param` keeps the lax bool.
        case "bool":
          return dir === "request" ? STRICT_BOOL : "bool";
        case "datetime":
          return inbound ? PY.datetime : "str";
        // Inbound, pydantic parses the ISO `YYYY-MM-DD` text into a date and
        // refuses anything else as a 422; outbound it is that text again.
        case "date":
          return inbound ? PY_CALENDAR_DATE : "str";
        case "json":
          return "object";
        case "File":
          // A `File` field crosses the wire as the shared `FileRef`
          // ({url,key,contentType,size}) on every other backend — .NET's
          // `FileRef` record, java's `FileRef`, hono's zod object. Falling
          // through to the `str` default below would type the DTO `str` while
          // the DOMAIN attribute is `FileRef`: `mypy --strict` rejects the
          // handoff (`Argument "doc" … has incompatible type "str"`), and the
          // published schema would say `string` where the other four say
          // object. `file-download.ddd` is the corpus fixture that exercises it.
          return PY.FileRef;
        default:
          return "str";
      }
    case "id":
      // A REFERENCE (`Customer id`) is a uuid on the wire and a `UUID` column
      // in Postgres.  A bare `str` let a non-uuid reach asyncpg, whose
      // `invalid input syntax for type uuid` escaped as a 500 (schemathesis
      // F2, and F3 through the query string — find parameters are annotated by
      // this same function).  `UuidStr` constrains the string AND publishes
      // `format: uuid`, so the answer is FastAPI's standard 422 and the spec
      // matches .NET's `Guid` / Java's `UUID` / Phoenix's `format: :uuid`.
      //
      // RESPONSE stays a bare `str`: the constraint is an INPUT gate, and the
      // response models are also fed by `to_wire` (which already yields the
      // stored uuid), so re-validating outbound buys nothing.
      return inbound ? wireModelRef(PY_UUID_STR) : "str";
    case "enum":
      return pyVoOrEnum(t.name);
    case "valueobject":
      // Wire models share one shape across directions; the request/
      // response difference only bites on top-level scalars (datetime /
      // money), which VOs carry as their declared field types — the
      // VO model uses the response spelling (plain JSON numbers /
      // parsed datetimes accept both directions via coercion).
      return voSuffix === "" ? wireVoRef(t.name) : wireVoRef(t.name, `${t.name}${voSuffix}`);
    case "entity":
      return `${t.name}Response`;
    case "array":
      return `list[${wireFieldType(t.element, ctx, dir, voSuffix)}]`;
    case "optional":
      return `${wireFieldType(t.inner, ctx, dir, voSuffix)} | None`;
    case "genericInstance":
      // `Provenanced[int]` — the value + lineage wire carrier as a
      // real generic model, NOT the `object` the default arm below would have
      // silently produced: a freeform `object` would erase the value's type
      // from the published OpenAPI schema, which is exactly the divergence the
      // carrier exists to remove.
      if (t.ctor === "provenanced") {
        return `${wireModelRef(PY_PROVENANCED)}[${wireFieldType(t.arg, ctx, dir, voSuffix)}]`;
      }
      return "object";
    default:
      return "object";
  }
}

/** The generic wire-carrier model's Python name. */
export const PY_PROVENANCED = "Provenanced";
/** The carrier model's type variable. */
const PY_PROV_TYPEVAR = "_ProvT";

/** `class Provenanced(BaseModel, Generic[_ProvT])` — the value + lineage
 *  carrier a `provenanced` field ships as.  A classic `TypeVar` +
 *  `Generic[T]` rather than PEP-695 `class Provenanced[T]`, so the model does
 *  not depend on pydantic's newer generic-syntax support.  `lineage` is the
 *  opaque `ProvLineage` audit blob (`json` in the IR — Loom does not model its
 *  interior), nullable for a field that has never been written. */
function provenancedModel(): string[] {
  return [
    "",
    "",
    `${PY_PROV_TYPEVAR} = ${TYPEVAR}("${PY_PROV_TYPEVAR}")`,
    "",
    "",
    `class ${PY_PROVENANCED}(${BASE_MODEL}, ${GENERIC}[${PY_PROV_TYPEVAR}]):`,
    `    """A provenanced field's value together with the lineage of the write`,
    "    that produced it — the same { value, lineage } object every other Loom",
    "    backend serves.  Storage keeps the two apart (a typed value column plus a",
    '    jsonb lineage column); only the wire folds them."""',
    "",
    ...provenancedTypeMembers({ kind: "none" }).map((m) =>
      m.type
        ? `    ${m.name}: ${PY_PROV_TYPEVAR}`
        : `    ${m.name}: dict[str, object] | None${m.optional ? " = None" : ""}`,
    ),
  ];
}

/** Does anything this context puts on the REQUEST side carry a `money`?
 *
 *  Decides whether `MoneyStr` (and its `json` / `re` / `PydanticCustomError`
 *  imports) is emitted at all.  Demand-driven on purpose: a context with no
 *  money keeps byte-identical wire models, and ruff's F401 would flag the dead
 *  imports otherwise.  Scans the three request-side surfaces — an aggregate's
 *  own fields (create/update bodies), its operation parameters, and value-object
 *  fields (nested in either) — through the optional/array wrappers. */
function typeHasMoney(t: TypeIR): boolean {
  switch (t.kind) {
    case "primitive":
      return t.name === "money";
    case "optional":
      return typeHasMoney(t.inner);
    case "array":
      return typeHasMoney(t.element);
    default:
      return false;
  }
}

function contextHasRequestMoney(ctx: BoundedContextIR): boolean {
  const inVo = ctx.valueObjects.some((vo) => vo.fields.some((f) => typeHasMoney(f.type)));
  const inAgg = ctx.aggregates.some(
    (a) =>
      a.fields.some((f) => typeHasMoney(f.type)) ||
      (a.operations ?? []).some((op) => (op.params ?? []).some((p) => typeHasMoney(p.type))),
  );
  // Repository FINDS too — a `find cheaperThan(limit: money)` renders a query
  // parameter annotated `MoneyStr`, and it is the one surface that can carry
  // money with none on the aggregate itself.  Omitting it here would emit a
  // routes module referencing an alias its wire_models never defined.
  const inFind = ctx.repositories.some((r) =>
    (r.finds ?? []).some((f) => (f.params ?? []).some((p) => typeHasMoney(p.type))),
  );
  return inVo || inAgg || inFind;
}

/** `UuidStr`, `Int32`, `WireStr`, … — the wire primitives every context's
 *  request and response models share, plus the `Provenanced[T]` carrier
 *  (`app/platform/http/wire_models.py`).  Demand-driven off the deployable's
 *  merged context. */
export function renderPyWirePrimitives(ctx: BoundedContextIR): string {
  const needsMoney = contextHasRequestMoney(ctx);
  const needsInstant = ctx.valueObjects.some((vo) =>
    vo.fields.some((f) => typeHasDatetime(f.type)),
  );
  // The `Provenanced[T]` carrier model — emitted here so every routes module
  // imports one definition instead of re-declaring the shape per aggregate.
  const hasProv = ctx.aggregates.some(
    (a) =>
      a.fields.some((f) => f.provenanced) ||
      a.parts.some((p) => p.fields.some((f) => f.provenanced)),
  );
  return lines(
    `"""Wire primitives shared by every request and response model.  Auto-generated."""`,
    "",
    PY_IMPORTS,
    "",
    PY_UUID_STR_DEF,
    needsMoney ? PY_MONEY_STR_DEF : null,
    "",
    PY_WIRE_NUM_DEF,
    "",
    PY_INT32_CHECK_DEF,
    PY_INT32_DEF,
    "",
    PY_INT32_PARAM_DEF,
    "",
    PY_WIRE_STR_DEF,
    needsInstant ? ["", "", ...PY_WIRE_INSTANT_DEF] : null,
    hasProv ? provenancedModel() : null,
    "",
  );
}

/** One Pydantic model per value object in `vos`, shared by request and response
 *  DTOs — the module text of the context's `schemas.py` (or the kernel's, for
 *  root-level value objects), or null when there is none.  `ctx` is the
 *  deployable's merged context, which the field-type renderers read. */
export function renderPyWireVoModels(
  vos: readonly ValueObjectIR[],
  ctx: BoundedContextIR,
): string | null {
  if (vos.length === 0) return null;
  // Dependency order — see the value-object emitter (`emit/value-objects.ts`).
  const models = orderValueObjectsByDependency([...vos]).map((vo) => {
    // A VO's own `invariant`s ride the SAME wire carriers the aggregate
    // command DTOs use (`Field(...)` + `@model_validator`).  Pydantic
    // validates a nested VO model on request parse, so a malformed VO field
    // is rejected at the wire boundary with 422 — matching the node (Zod
    // `<VO>Schema`) and Elixir (VO changeset) backends, instead of falling
    // through to the domain constructor's `DomainError` → 400.
    const available = new Set(vo.fields.map((f) => f.name));
    const constraints = createFieldConstraints(vo.invariants, available);
    const messages = createFieldMessageValidator(vo.invariants, available);
    const validator = createModelValidator(vo.invariants, available, vo.name);
    return lines(
      "",
      "",
      `class ${vo.name}(${BASE_MODEL}):`,
      vo.fields.map((f) => {
        // A VO subfield declared optional (`line2: string?`) must be OMISSIBLE
        // on the wire.  Pydantic reads `X | None` with NO DEFAULT as
        // required-but-nullable, so without the `= None` a body that simply
        // leaves the subfield out is rejected with
        // `422 … {"pointer": "/home/line2", "message": "Field required"}` —
        // while the aggregate's own optional fields, emitted by
        // `routes-builder`, always carried the default.  Same rule, applied to
        // the nested VO model.  `withFieldConstraint` folds the default into
        // `Field(default=None, …)` when the subfield also carries an invariant.
        const optional = f.optional || f.type.kind === "optional";
        const base = voFieldPyType(f.type, ctx);
        const decl = !optional
          ? base
          : base.endsWith("| None")
            ? `${base} = None`
            : `${base} | None = None`;
        return withFieldConstraint(f.name, decl, constraints.get(f.name));
      }),
      messages,
      validator,
    );
  });
  return lines(
    `"""Pydantic wire models for value objects.  Auto-generated."""`,
    "",
    PY_IMPORTS,
    models.join(""),
    "",
  );
}
