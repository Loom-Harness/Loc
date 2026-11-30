// The names Loom ships as built-in types and declarations.  The language
// itself reserves them: an authored declaration with one of these names fails
// with `loom.parse-error#reserved-name`, so no author can shadow a built-in and
// no feature mints its own reserved-name check.  The toolchain's own splices
// (the parse service in `src/macros/stdlib/parse.ts`) still declare them,
// because the refusal reads only authored nodes.
//
// This is the ONE list.  `test/language/builtin-type-names-census.test.ts`
// pins the `PrimitiveType` keyword alternation in `ddd.langium` and the
// built-in declarations the macro layer splices against it, so a new built-in
// name lands here or the census fails.
//
// Not this list: the target-language identifiers generated code binds (the
// per-target reserved-name table), and `Done` / `Rejected` / `Exhausted`,
// which are soft keywords meaningful only as the arms of a `match` on a
// `send` — an author may still declare a type with those names.
//
// Pure data, zero dependencies.

/** Built-in names that stand in a type position (`f: File`,
 *  `int or ParseError`).  The ones the grammar spells as keywords of
 *  `PrimitiveType` are `BUILTIN_TYPE_KEYWORDS`. */
export const BUILTIN_TYPE_NAMES = [
  "File",
  "AuditEntry",
  "bytes",
  "ParseError",
  "EventMeta",
] as const;

/** The built-in type names that are keywords of the `PrimitiveType` rule. */
export const BUILTIN_TYPE_KEYWORDS = ["File", "AuditEntry"] as const;

/** Built-in declarations that are not types in position: the parse service's
 *  enums and the service itself. */
export const BUILTIN_DECLARATION_NAMES = ["ParseTarget", "ParseFailure", "TextParser"] as const;

/** Every name only the toolchain may declare. */
export const RESERVED_BUILTIN_NAMES: ReadonlySet<string> = new Set<string>([
  ...BUILTIN_TYPE_NAMES,
  ...BUILTIN_DECLARATION_NAMES,
]);
