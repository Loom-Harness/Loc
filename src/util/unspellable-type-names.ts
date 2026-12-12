// The model type names a frozen backend cannot spell in one generated unit.
//
// Two backends write a model's type name through an import the finalizer has
// no way to re-spell, so a model that declares the name generates only up to a
// throw.  They are refused at validation instead
// (`loom.target-unsupported#python-wire-model-name` /
// `#java-library-type-name`, the `names:*` rows of the capability table).
// `test/system/unspellable-type-names.test.ts` generates each entry on its
// target and requires the generator to fail where the refusal fires.

/** Python: a value object `X` is sent as the wire model `X` + this suffix
 *  (`src/generator/python/emit/http-models.ts`).  A value object or enum that
 *  is itself called `X` + the suffix binds the same name in the schemas
 *  module, and neither side is the framework's, so no alias can separate them. */
export const PYTHON_WIRE_MODEL_SUFFIX = "Model";

/** Java: the JDK / library types a unit that also imports an aggregate or
 *  entity part by its simple name takes a single-type import of.  Java has no
 *  import alias, so an aggregate or entity part of one of these names binds
 *  the name twice in that unit. */
export const JAVA_LIBRARY_TYPE_NAMES: readonly string[] = [
  "ApplicationEventPublisher",
  "BigDecimal",
  "Instant",
  "List",
  "ObjectOptimisticLockingFailureException",
  "UUID",
];
