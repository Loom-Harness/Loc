// The IR name of every binding a workflow / handler body declares.
//
// The language lets a body reuse a name (`if let n = n { … }`, two sibling
// `if let n`), while everything after lowering reads a name as ONE binding: the
// save derivation keys the rows a body dirties by name, and an `if let` binds
// in the block around it on some targets.  So a binding that hides another, or
// that repeats one of its own statement list, gets a name of its own here
// (`n2`), and its references follow it (`Env.locals`' `irName`).
//
// Bindings that cannot meet keep the source name: the variables of two sibling
// loops, or of two arms of a `match`.  So does a loop or arm variable that hides a
// parameter: a parameter is no row a body saves, and the block's own scope holds it.

import { type AstNode, AstUtils, isReference } from "langium";
import {
  isForStmt,
  isIfLetStmt,
  isIfStmt,
  isLetStmt,
  isMatchStmt,
  isStepStmt,
  isWithStmt,
  type Statement,
} from "../../language/generated/ast.js";

/** One nested statement list of a statement, with the binding it opens with. */
interface NestedList {
  binder?: { node: AstNode; name: string };
  body: readonly Statement[];
}

function nestedLists(s: Statement): NestedList[] {
  if (isForStmt(s)) return [{ binder: { node: s, name: s.var }, body: s.body }];
  if (isIfStmt(s)) {
    return [
      { body: s.thenBody },
      ...(s.elseIf ? [{ body: [s.elseIf] }] : []),
      { body: s.elseBody },
    ];
  }
  if (isMatchStmt(s)) {
    return [
      ...s.varArms.map((arm) => ({
        ...(arm.binding ? { binder: { node: arm, name: arm.binding } } : {}),
        body: arm.body,
      })),
      { body: s.elseBody },
    ];
  }
  if (isStepStmt(s) || isWithStmt(s)) return [{ body: s.body }];
  return [];
}

/** Every word the body spells, so a chosen name captures none.  Any string a node holds
 *  counts, whatever its property is called: a new binder in the grammar needs no entry
 *  here, and a word that is no identifier only rules out a name nobody misses. */
function spelledNames(body: readonly Statement[]): Set<string> {
  const names = new Set<string>();
  const take = (v: unknown): void => {
    if (typeof v === "string") names.add(v);
    else if (Array.isArray(v)) v.forEach(take);
    else if (isReference(v)) names.add(v.$refText);
  };
  for (const s of body) {
    for (const n of [s, ...AstUtils.streamAllContents(s)]) {
      for (const [key, v] of Object.entries(n)) if (!key.startsWith("$")) take(v);
    }
  }
  return names;
}

/** The bindings of `body` whose IR name is not their source name, by the
 *  declaring node.  `params` are the names in scope before the body starts. */
export function renamedBindings(
  body: readonly Statement[],
  params: Iterable<string>,
): ReadonlyMap<AstNode, string> {
  const renamed = new Map<AstNode, string>();
  const outer = new Set(params);
  const used = new Set([...spelledNames(body), ...outer]);
  const bind = (node: AstNode, name: string, taken: boolean): void => {
    if (!taken) return;
    let own = name;
    for (let i = 2; used.has(own); i++) own = `${name}${i}`;
    used.add(own);
    renamed.set(node, own);
  };
  /** Walks one list; answers every name declared in it, at any depth. */
  const walk = (
    list: readonly Statement[],
    visible: ReadonlySet<string>,
    /** The visible names the body bound itself. */
    boundOutside: ReadonlySet<string>,
  ): Set<string> => {
    const inScope = new Set(visible);
    const bound = new Set(boundOutside);
    const declared = new Set<string>();
    const nested = (n: NestedList): void => {
      const inner = new Set(inScope);
      const boundInner = new Set(bound);
      if (n.binder) {
        bind(n.binder.node, n.binder.name, bound.has(n.binder.name));
        boundInner.add(n.binder.name);
        inner.add(n.binder.name);
        declared.add(n.binder.name);
      }
      for (const name of walk(n.body, inner, boundInner)) declared.add(name);
    };
    for (const s of list) {
      if (isLetStmt(s)) {
        bind(s, s.name, inScope.has(s.name) || declared.has(s.name));
        inScope.add(s.name);
        bound.add(s.name);
        declared.add(s.name);
      } else if (isIfLetStmt(s)) {
        bind(s, s.var, inScope.has(s.var) || declared.has(s.var));
        declared.add(s.var);
        for (const name of walk(
          s.thenBody,
          new Set([...inScope, s.var]),
          new Set([...bound, s.var]),
        ))
          declared.add(name);
        nested({ body: s.elseBody ?? [] });
      } else {
        // The lists of one statement exclude each other or stand alone.
        for (const n of nestedLists(s)) nested(n);
      }
    }
    return declared;
  };
  walk(body, outer, new Set());
  return renamed;
}
