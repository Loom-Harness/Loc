import { wordedCalls } from "../../../language/decl-header.js";
import { type Aggregate, isAggregate, isBoundedContext } from "../../../language/generated/ast.js";
import {
  applyCapability,
  assignStmt,
  callExpr,
  defineMacro,
  nullLit,
  operation,
  requiresStmt,
} from "../../api/index.js";
import { boolLit, nowExpr } from "../../api/ui-factories.js";

const CAPABILITY = "softDeletable";

/** Whether `softDeletable` reaches the aggregate without this macro: written on
 *  it, on its context (`is softDeletable`, or `has softDelete`, which applies
 *  it), or on a base it extends.  Read off the written names, since macros run
 *  before linking. */
function isSoftDeletable(agg: Aggregate, seen: ReadonlySet<Aggregate> = new Set()): boolean {
  if (seen.has(agg)) return false;
  const ctx = agg.$container;
  const written = (header: Aggregate["header"]) =>
    wordedCalls(header).some((i) => i.word === "is" && i.call.name === CAPABILITY);
  if (written(agg.header)) return true;
  if (!isBoundedContext(ctx)) return false;
  if (written(ctx.header) || wordedCalls(ctx.header).some((i) => i.call.name === "softDelete"))
    return true;
  const base = ctx.members.find(
    (m): m is Aggregate => isAggregate(m) && m.name === agg.superType?.$refText,
  );
  return base !== undefined && isSoftDeletable(base, new Set([...seen, agg]));
}

/** Soft-delete operations (typed-capabilities.md).
 *
 * Adds the `softDelete()` / `restore()` mutations to an aggregate.  The state
 * and the query filter are the built-in `softDeletable` capability's, which the
 * macro applies to its host when nothing else does:
 *
 *   aggregate Order has softDelete { subject: string }
 *
 *   ↓  is softDeletable → isDeleted, deletedAt, filter !this.isDeleted
 *      operation softDelete() / restore()
 *
 * AUTHORIZATION (`requires:`).  Both emitted operations are public commands
 * with macro-owned bodies, so — exactly like `crud` — under
 * `auth { enforcement: denyByDefault }` a bare `has softDelete` could not
 * validate: two `loom.default-deny-ungated` errors on members the author has
 * no surface to gate.  Hand the macro a function-form `policy` and both
 * operations open with `requires <Policy>()`:
 *
 *   has softDelete(requires: RecordsManager) */
export default defineMacro({
  name: "softDelete",
  target: "aggregate",
  apiVersion: 1,
  params: {
    /** Name of a parameterless function-form `policy` to gate both emitted
     * operations with.  Spliced as `requires <Policy>()`, the first statement
     * of each body.  See the `requires:` note above. */
    requires: { kind: "ref", of: "Policy", optional: true },
  },
  description:
    "Adds softDelete()/restore() operations to an aggregate, and applies the " +
    "built-in `softDeletable` capability (the isDeleted/deletedAt state and the " +
    "read filter) when the aggregate does not have it.",
  expand({ target, args }) {
    // `requires:` resolves to the function-form `policy` node itself.  A
    // parameterised policy can't be called from here (the macro has nothing
    // to pass it), so refuse it at the call site rather than emit a body that
    // fails `loom.policy-fn-arity` on a line the author never wrote.
    const policy = args.requires as { name?: string; params?: readonly unknown[] } | undefined;
    if (policy && (policy.params?.length ?? 0) > 0) {
      throw new Error(
        `requires: policy '${policy.name}' takes ${policy.params?.length} parameter(s); ` +
          "softDelete can only call a parameterless policy — wrap it in one " +
          `(\`policy Gate(): bool = ${policy.name}(...)\`)`,
      );
    }
    // Built fresh per operation: an AST node has ONE container, so two
    // bodies need two statements, not one shared node.
    const gate = () => (policy?.name ? [requiresStmt(callExpr(policy.name, []))] : []);
    return [
      ...(isSoftDeletable(target as Aggregate) ? [] : [applyCapability(CAPABILITY)]),
      operation(
        "softDelete",
        [],
        [...gate(), assignStmt("isDeleted", boolLit(true)), assignStmt("deletedAt", nowExpr())],
      ),
      operation(
        "restore",
        [],
        [...gate(), assignStmt("isDeleted", boolLit(false)), assignStmt("deletedAt", nullLit())],
      ),
    ];
  },
});
