import type { Aggregate } from "../../../language/generated/ast.js";
import { SOFT_DELETABLE } from "../../../util/soft-delete.js";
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
import { isSoftDeletable } from "./_soft-deletable.js";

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
 * `restore()` is for a row the filter hides, so the handler `has handlers` writes for it
 * loads the row past the filter (`Order.get(cmd.id) ignoring softDeletable`), and no
 * generated page offers it: none of them shows a deleted row.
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
      ...(isSoftDeletable(target as Aggregate) ? [] : [applyCapability(SOFT_DELETABLE)]),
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
