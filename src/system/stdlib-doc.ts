// Generator for `docs/stdlib.md` — the standard-library reference, built
// from the registries so the doc is a projection of the single source of
// truth (never hand-maintained, never drifting):
//   - Layer 0 scalar intrinsics  → src/util/intrinsics.ts
//   - collection operations      → src/util/collection-ops.ts
//   - value-object equality      → src/util/value-object-intrinsics.ts
//   - Layer 1 ambient prelude    → src/language/stdlib-source.ts
//
// `scripts/gen-stdlib-docs.mjs` writes the output; a drift test
// (`test/system/stdlib-doc-sync.test.ts`) re-renders and compares against
// the committed file so a registry change without a doc regen fails CI —
// the same guard `langium-generated.yml` gives the parser output.  Lives at
// the system layer (the top of language → ir → generator → system): it may
// read the util catalogues and the language-layer prelude source, never the
// reverse.

import { tableNameFor } from "../ir/enrich/storage-names.js";
import { STD_SOURCES } from "../language/stdlib-source.js";
import { BUILTIN_AGGREGATES } from "../util/builtin-aggregates.js";
import {
  BUILTIN_AGGREGATE_DECLARATION_NAMES,
  BUILTIN_TYPE_NAMES,
  MONEY_DECLARATION_NAMES,
  PARSE_DECLARATION_NAMES,
  PERMISSION_QUERY_DECLARATION_NAMES,
  QUEUE_STATS_DECLARATION_NAMES,
  SHARE_GRANTEE_KINDS,
  SHARING_DECLARATION_NAMES,
} from "../util/builtin-type-names.js";
import { COLLECTION_OP_SIGNATURES, renderCollectionSignature } from "../util/collection-ops.js";
import { INTRINSIC_SIGNATURES, type IntrinsicReceiver } from "../util/intrinsics.js";
import { ISO_4217_CODES } from "../util/iso4217.js";
import { routeSegmentFor } from "../util/storage-names.js";
import {
  VALUE_OBJECT_EQUALS,
  valueObjectEqualsSignature,
} from "../util/value-object-intrinsics.js";

/** Do-not-edit banner — points a reader who opens the file at the regen
 *  command instead of hand-editing. */
const BANNER =
  "<!-- GENERATED FILE — do not edit by hand.  Regenerate with `npm run docs:stdlib`\n" +
  "     (source of truth: src/util/intrinsics.ts, src/util/collection-ops.ts,\n" +
  "     src/language/stdlib-source.ts). -->";

/** Receiver groups rendered in order; each becomes an intrinsic sub-table
 *  when the catalogue has rows for it. */
const RECEIVER_ORDER: ReadonlyArray<{ receiver: IntrinsicReceiver; heading: string }> = [
  { receiver: "string", heading: "string" },
  { receiver: "int", heading: "int" },
  { receiver: "long", heading: "long" },
  { receiver: "decimal", heading: "decimal" },
  { receiver: "money", heading: "money" },
  { receiver: "date", heading: "date" },
  { receiver: "datetime", heading: "datetime" },
  { receiver: "duration", heading: "duration" },
];

/** One-line human blurb per prelude module (keyed by the STD_SOURCES key). */
const PRELUDE_BLURBS: Readonly<Record<string, string>> = {
  strings: "String predicates and shaping.",
  math: "Numeric clamping, ratios, and rounding.",
  temporal: "Datetime comparisons against `now()`, and `today()`'s UTC calendar date.",
};

function intrinsicTable(receiver: IntrinsicReceiver): string {
  const rows = INTRINSIC_SIGNATURES.filter((s) => s.receiver === receiver && !s.internal);
  if (rows.length === 0) return "";
  const lines = [
    `#### \`${receiver}\``,
    "",
    "| op | signature | queryable |",
    "| --- | --- | --- |",
    ...rows.map((s) => `| \`${s.name}\` | \`${s.signature}\` | ${s.queryable ? "yes" : "no"} |`),
    "",
  ];
  return lines.join("\n");
}

/** Render the full `docs/stdlib.md` body.  Pure: same registries in →
 *  byte-identical markdown out (the drift test relies on this). */
export function renderStdlibMarkdown(): string {
  const out: string[] = [];

  out.push("# Standard library");
  out.push("");
  out.push(BANNER);
  out.push("");
  out.push(
    "Loom ships a small standard library in two layers.  **Layer 0** is the set of",
    "built-in *intrinsics* — irreducible operations on scalar and collection",
    "receivers that the compiler renders natively on every backend (and, where",
    "marked queryable, pushes down to SQL).  **Layer 1** is the *ambient prelude* —",
    "ordinary expression-form top-level functions written in Loom on top of Layer 0,",
    "callable with nothing imported and inlined at each call site.",
    "",
    "This page is generated from the registries; see `docs/language.md` for the",
    "surrounding expression-language reference.",
    "",
  );

  // ---- Layer 0: scalar intrinsics --------------------------------------
  out.push("## Layer 0 — scalar intrinsics");
  out.push("");
  out.push(
    "Built-in operations on a scalar receiver.  A `queryable` op may appear in a",
    "criterion or capability `filter` predicate; a non-queryable one there is",
    "rejected (`loom.criterion-not-selectable`) rather than silently degrading.",
    "",
    "`startsWith` is the one BOOL-returning queryable op, so it stands alone as a",
    "whole predicate (`filter this.code.startsWith(p)`) instead of feeding a",
    "comparison.  It lowers to an ANCHORED position test on every backend",
    "(`strpos(col, $p) = 1`, JPQL `locate(:p, col) = 1`, EF Core's one-argument",
    "`StartsWith`) rather than `col LIKE $p || '%'`: the argument is a value, so a",
    "`%` or `_` inside it matches literally.",
    "",
    "These are Loom's OWN spellings, translated per target — `s.toUpper()` is",
    "`toUpperCase()` in JavaScript, `.ToUpper()` in C#, `String.upcase/1` in",
    "Elixir.  Two carry semantics the host language spells the same but defines",
    "differently, so read the contract, not the name: **`replace` replaces every",
    "occurrence** (not just the first), and **`substring(start, len)` takes a",
    "LENGTH** (not an end index).",
    "",
    "Available in aggregate/operation bodies on all five backends, and in page /",
    "component expressions on the four JS frontends (React / Vue / Svelte /",
    "Angular), which share the TypeScript backend's snippet table.  Feliz and",
    "Flutter page bodies do not translate them yet.",
    "",
  );
  for (const { receiver } of RECEIVER_ORDER) {
    const table = intrinsicTable(receiver);
    if (table) out.push(table);
  }

  // ---- collection operations -------------------------------------------
  out.push("## Collection operations");
  out.push("");
  out.push(
    "Operations on a collection receiver `T[]`.  These render in-memory on every",
    "backend that executes domain logic; they are non-queryable (a reference-",
    "collection `contains` is the one exception — it pushes down to an `EXISTS`",
    "subquery).  `λ` is a lambda whose parameter is bound to the element type.",
    "",
    "**Nine of these render in a page body too.**  The ops that RESHAPE a",
    "collection — `count`, `where`, `any`, `all`, `map`, `sortBy`, `take`,",
    "`skip`, `join` — have a real renderer on every frontend (React / Vue /",
    "Svelte / Angular / Feliz / Flutter, and the Phoenix LiveView walker), so",
    "`rows.where(o => o.open).count` is an ordinary page expression.",
    "",
    "The other eight are refused in a page / component / store expression",
    "(`loom.frontend-collection-op-unsupported`), because the frontends disagree",
    "on how the RESULT is represented: `sum` / `min` / `max` / `avg` fold",
    "arithmetic, and `money` is a `Decimal` object on the JS frontends and",
    "Phoenix but a native scalar on Feliz and Flutter; `first` / `firstOrNull`",
    "differ on emptiness and on the optional type; `distinct` / `contains` need",
    "value equality, which Flutter's generated models do not define.  For those,",
    "compute the value in an aggregate `derived` or a",
    "`projection` read model and bind the result in the page.  See",
    "[`page-metamodel.md` §8.1](page-metamodel.md).",
    "",
    "| op | signature |",
    "| --- | --- |",
    ...COLLECTION_OP_SIGNATURES.map(
      (s) => `| \`${s.name}\` | \`${renderCollectionSignature(s)}\` |`,
    ),
    "",

    "`list + item` is no op of this table: it is the one operator on a list, a new",
    "list with the item at its end.  See",
    "[Adding an item](language-reference/05-expressions.md#adding-an-item--list--item).",
    "",
  );

  // ---- value-object intrinsics -------------------------------------------
  out.push("## Value-object equality");
  out.push("");
  out.push(
    "Every value object answers one member it does not declare:",
    "",
    "| op | signature |",
    "| --- | --- |",
    `| \`${VALUE_OBJECT_EQUALS}\` | \`${valueObjectEqualsSignature("Self")}\` |`,
    "",
    `\`a.${VALUE_OBJECT_EQUALS}(b)\` is VALUE equality — field by field, the`,
    "defining property of a value object — and means exactly what `a == b` means",
    "on two value objects.  It lowers to that same comparison, so each backend",
    "renders its own value-equality idiom: python `==` (frozen-dataclass",
    "`__eq__`), Java `Objects.equals` (record `equals`), .NET record `==`, Elixir",
    "`<App>.ValueObject.equal?/2` (field-wise across the map, column and",
    "collection-element shapes a value object takes there), TypeScript the",
    "`equals()` method every value-object class emits.  The",
    "argument must be the same value object type and the receiver must be",
    "non-null (the `loom.intrinsic-*` diagnostics); a value object that declares",
    `its own \`${VALUE_OBJECT_EQUALS}\` member keeps it.  Domain logic only — in a`,
    "page expression compare the fields you mean instead.",
    "",
  );

  // ---- reserved built-in names -------------------------------------------
  const code = (names: readonly string[]): string => names.map((n) => `\`${n}\``).join(", ");
  out.push("## Reserved built-in names");
  out.push("");
  out.push(
    "The names Loom ships as built-in types and declarations are reserved by the",
    "language: an authored declaration with one of them is refused with",
    "`loom.parse-error#built-in-name`, so no model can shadow a built-in.",
    "",
    `- Built-in types: ${code(BUILTIN_TYPE_NAMES)}.`,
    `- Built-in declarations: ${code(PARSE_DECLARATION_NAMES)} (the text parse service, seen by a`,
    `  context that parses text), ${code(SHARING_DECLARATION_NAMES)} (\`enum { ${SHARE_GRANTEE_KINDS.join(", ")} }\`,`,
    "  a share's grantee kind, seen by a context holding an aggregate `has sharing`),",
    `  ${code(PERMISSION_QUERY_DECLARATION_NAMES)} (\`payload { allowed: bool }\`, what a permission query answers) and`,
    `  ${code(QUEUE_STATS_DECLARATION_NAMES)} (\`payload { depth: int, consumers: int }\`, what a queue's \`stats()\` answers).`,
    `- Built-in aggregates: ${code(BUILTIN_AGGREGATE_DECLARATION_NAMES)} (each aggregate, its`,
    "  repository and its response record; see below).",
    `- Money: ${code(MONEY_DECLARATION_NAMES)} (see below).`,
    "",
  );

  // ---- money -------------------------------------------------------------
  out.push("## Money and Currency");
  out.push("");
  out.push(
    "An amount with its currency, seen by a context that names either:",
    "",
    "<!-- ddd-fence: skip — intentional: shows the library the toolchain provides, which a model cannot declare -->",
    "```ddd",
    "enum Currency { <the ISO 4217 codes> }   // written bare: `currency: EUR`",
    "valueObject Money { amount: money  currency: Currency }",
    "```",
    "",
    `\`Currency\` declares the ${ISO_4217_CODES.length} active ISO 4217 alphabetic codes.  The`,
    "operators over `Money` and the currency check are in",
    "[`language.md`](language-reference/05-expressions.md#money-and-currency--operators).",
    "",
  );

  // ---- word search -------------------------------------------------------
  out.push("## Word search — `matches(q, a, b, …)`");
  out.push("");
  out.push(
    "`matches(q, title, note)` in a query condition holds where every word of `q` starts a",
    "word in one of the string fields, upper and lower case being equal.  The rule, its",
    "index `Entity.search(a, b)` and what it refuses are in",
    "[the queries chapter](language-reference/10-repositories-and-queries.md#word-search--matches).",
    "",
  );

  // ---- snapshot / changes ------------------------------------------------
  out.push("## Snapshots — `snapshot(x)`, `changes(a, b)` and `typeName(x)`");
  out.push("");
  out.push(
    "Two free calls over an aggregate row, in domain-logic bodies (operations, handlers):",
    "",
    "```ddd",
    "let before = snapshot(this)                       // OrderSnapshot",
    "let diff   = changes(before, snapshot(this))      // AuditFieldChange[]: { field, before, after }",
    "let first  = changes(null, snapshot(this))        // a first snapshot: every member is new",
    "```",
    "",
    "- A snapshot is the aggregate's declared response record without its `stamped`",
    "  and `token` rows (`internal` and `secret` fields are not response rows).  It is",
    "  built through the same serializer an entity read uses, so enum names, value-object",
    "  members and datetimes agree with the wire.  An aggregate with no response record",
    "  has nothing to snapshot (`loom.snapshot-no-response`).",
    "- A `sensitive(…)` member is held by value in the snapshot.  How it is stored on a",
    "  record that outlives the request is a separate decision (`snapshotMemberForm`).",
    "- `changes(a, b)` lists one `{ field, before, after }` per member whose value",
    "  differs.  A member missing from either snapshot reads as null, so snapshots taken",
    "  before and after a field was added or removed still compare.",
    "- Node only: a frozen target refuses both (`loom.target-frozen-unsupported`).",
    "  Operands: `loom.snapshot-operand`.",
    "",
    "`typeName(x)` is the name of the aggregate row `x` is, as a string (`typeName(this)`",
    'in `Order` is `"Order"`).  It is how capability source names its host: the',
    "prelude's `changeAudited` records `targetType: typeName(this)`.  It is resolved at",
    "compile time, so every target renders it as a string literal.",
    "",
  );

  // ---- built-in aggregates ---------------------------------------------
  out.push("## Built-in aggregates");
  out.push("");
  out.push(
    "The runtime's own rows, read and acted on through the ordinary aggregate surface.",
    "A built-in aggregate has no `.ddd` source: it is ambient in the contexts that use",
    "its feature, it cannot be declared, extended or unfolded, and Loom code never",
    "writes one (`loom.builtin-readonly`) — its operations are its only writes, and",
    "their effects are the runtime's.  Its id stands only in a request: a command,",
    "query or response record, or a handler, workflow-create, page or component",
    "parameter (`loom.builtin-position`).",
    "",
    "It is gated like any aggregate, and it is refused (403) until it is: `policy",
    "{ read X requires … }` opens its list and by-id reads, `policy { write X requires",
    "… }` its operations, whatever the system's `enforcement:`.  Under a tenancy it is",
    "tenant-owned: a caller sees the rows of the tenant it operates in.  It is served",
    "when its context is, read in a handler through its name, and rendered on",
    "`platform: node`; a frozen backend refuses a model that names it",
    "(`loom.target-frozen-unsupported`).",
    "",
  );
  for (const b of BUILTIN_AGGREGATES) {
    out.push(`### \`${b.name}\``);
    out.push("");
    out.push(
      `Seen by ${b.seenBy}; read through \`${b.name}\`, answered as \`${b.response}\`.`,
      "",
      "| Field | Type | |",
      "|---|---|---|",
      ...b.fields.map(
        (f) => `| \`${f.name}\` | \`${f.enumName ?? f.type}${f.optional ? "?" : ""}\` | ${f.doc} |`,
      ),
      "",
      ...(b.perContext
        ? [
            `Each context that sees it serves its own rows at its own address: a context \`Sales\` answers \`GET /${routeSegmentFor(b.name)}/sales\` (\`listSales${b.repository}\`) and \`GET /${routeSegmentFor(b.name)}/sales/{id}\` (\`getSales${b.name}ById\`).`,
            "",
          ]
        : []),
      ...(b.store.kind === "context"
        ? [
            `Its rows live in a table of the context's own (\`${tableNameFor(b.name)}\`)${b.capabilities.includes("appendOnly") ? ", written once: every update and delete is refused (`Immutable`, 409)" : ""}.`,
            "",
          ]
        : []),
      ...(b.operations.length > 0
        ? [
            "| Operation | Effect |",
            "|---|---|",
            ...b.operations.map((o) => `| \`${o.name}()\` | ${o.doc} |`),
            "",
          ]
        : []),
    );
  }

  // ---- Layer 1: the ambient prelude ------------------------------------
  out.push("## Layer 1 — the ambient prelude");
  out.push("");
  out.push(
    "Auto-injected top-level functions, callable in any `.ddd` with nothing",
    "imported.  Each is expression-form, so a call inlines and an uncalled",
    "function emits nothing; a user-declared top-level function of the same name",
    "shadows the prelude.",
    "",
  );
  for (const [name, source] of Object.entries(STD_SOURCES)) {
    out.push(`### \`${name}\``);
    out.push("");
    const blurb = PRELUDE_BLURBS[name];
    if (blurb) {
      out.push(blurb);
      out.push("");
    }
    out.push("```ddd");
    out.push(source.trim());
    out.push("```");
    out.push("");
  }

  // Single trailing newline.
  return `${out.join("\n").replace(/\n+$/, "")}\n`;
}
