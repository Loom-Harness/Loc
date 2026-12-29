// The repository contract's surface verbs (D-REPO-VERBS):
//
//   Repo.get(id)                         the row; absent → not-found
//   Repo.find(id)                        the row or none (`T?`)
//   Repo.find(<Criterion>)               the first match or none (`T?`)
//   Repo.getBy(col: v) / findBy(col: v)  a natural-key read (repo-key-lookup.ts)
//   Repo.all(<Criterion | Retrieval>, sort: [...], page: {...})   the rows
//   Repo.all()                           the whole collection
//   Repo.remove(x)                       delete
//
// This file owns the shape rules the grammar cannot state:
//
//   - loom.repo-get-criterion  — `get(<Criterion>)`: `get` takes an id; the
//                                criterion read is `find`;
//   - loom.repo-find-retrieval — `find(<Retrieval>)`: a retrieval is a list
//                                read, so it goes to `all`;
//   - loom.repo-all-arg        — `all(x)` whose argument is no criterion or
//                                retrieval reference, and, in a context
//                                `test`, an aggregate-rooted `all` with any
//                                argument (the test reads the whole
//                                collection; every backend's test renderer
//                                calls the unfiltered list read);
//   - loom.repo-sort-placement — a `sort:` slot anywhere but `all(<Criterion>)`
//                                or an in-memory `sortBy`
//                                (a retrieval carries its own `sort:`);
//   - loom.repository-unknown  — a repository verb on a name that is no
//                                repository: an undeclared name, or (outside a
//                                context `test`) an aggregate.  Unreported, the
//                                call typed as whatever the receiver fell back
//                                to — `X.all(C)` as the collection quantifier
//                                `all(pred)`, a `bool`;
//   - loom.repo-unknown-call   — a repository verb in a unit `test`, which has
//                                no repository; and a call on an aggregate's (or repository's)
//                                name by a member that is neither `create` nor
//                                a repository verb that position reads with.
//                                The name is no value, so lowering has nothing
//                                to resolve the call against in any body.
//
// A receiver is a repository when it names one in the enclosing context.  A
// context `test` body reads by AGGREGATE name (`Order.get(id)`), so there an
// aggregate receiver counts too.  The criterion / retrieval classification is
// the one the lowerer uses (`language/repo-query-arg.ts`).

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { BUILTIN_AGGREGATES } from "../../util/builtin-aggregates.js";
import { nearestName } from "../../util/edit-distance.js";
import { plural, repositoryName } from "../../util/naming.js";
import {
  CONTRACT_VERBS,
  isRepoVerbAt,
  isRepoWriteName,
  REPOSITORY_CONTRACT,
  type RepoVerbPosition,
  repositoryVerb,
} from "../../util/repository-contract.js";
import { contextMembers } from "../builtin-libraries.js";
import { isFactoryMember } from "../factory-call.js";
import {
  type Aggregate,
  type BoundedContext,
  type CallArg,
  isAggregate,
  isAssignOrCallStmt,
  isBoundedContext,
  isDomainService,
  isEntityPart,
  isLetStmt,
  isLValue,
  isMemberSuffix,
  isNameRef,
  isPostfixChain,
  isRepository,
  isTestBlock,
  isTestE2E,
  isUi,
  isValueObject,
  isWorkflow,
  type LValue,
  type MemberSuffix,
  type Model,
  type PostfixChain,
} from "../generated/ast.js";
import { localDeclarations } from "../local-decl.js";
import { classifyRepoArg, queryNamesOf, queryRefOf } from "../repo-query-arg.js";
import { envForNode } from "../type-system.js";
import { typingFor } from "../typing/shared.js";
import { modelContents } from "./model-contents.js";

/** The bounded context whose repositories (and, in a context `test`, whose
 *  aggregates) a receiver name resolves against. */
function contextOf(node: AstNode): { ctx: BoundedContext; inTest: boolean } | undefined {
  const test = AstUtils.getContainerOfType(node, isTestBlock);
  const target = test?.target?.ref;
  if (test && target && isBoundedContext(target)) return { ctx: target, inTest: true };
  const ctx = AstUtils.getContainerOfType(node, isBoundedContext);
  return ctx ? { ctx, inTest: test !== undefined } : undefined;
}

/** Is `name` a repository receiver at `node`?  A built-in aggregate's counts where the
 *  context has it. */
function isRepoReceiver(name: string, node: AstNode): BoundedContext | undefined {
  const where = contextOf(node);
  if (!where) return undefined;
  const hit = contextMembers(where.ctx).some(
    (m) => (isRepository(m) || (where.inTest && isAggregate(m))) && m.name === name,
  );
  return hit ? where.ctx : undefined;
}

/** A repository verb called on `receiver`, which names no repository.  The
 *  typing pass leaves such a read unknown — `unresolved-name` for a name
 *  declared nowhere, `not-a-value` for an aggregate read outside a context
 *  `test` — and this names the cause. */
function reportNotARepository(
  chain: PostfixChain,
  receiver: string,
  s: MemberSuffix,
  accept: ValidationAcceptor,
): void {
  const verb = s.member;
  if (!repositoryVerb(verb)) return;
  for (let c: AstNode | undefined = chain.$container; c; c = c.$container) {
    if (isUi(c) || isTestE2E(c) || isTestBlock(c)) return;
  }
  const where = contextOf(chain);
  if (!where) return;
  const t = typingFor(chain).typeAt(s);
  if (t?.kind !== "unknown") return;
  const aggregates = where.ctx.members.filter(isAggregate);
  const declared = aggregates.length
    ? ` Its aggregates are: ${aggregates.map((a) => `'${a.name}'`).join(", ")}.`
    : "";
  if (t.cause === "unresolved-name") {
    const agg = where.ctx.members.find((m) => isAggregate(m) && plural(m.name) === receiver);
    accept(
      "error",
      diagMessage("loom.repository-unknown", {
        receiver,
        verb,
        ctx: where.ctx.name,
        agg: agg && isAggregate(agg) ? agg.name : "<Aggregate>",
        declared,
      }),
      { node: chain, code: "loom.repository-unknown" },
    );
    return;
  }
  const agg = where.ctx.members.find((m) => isAggregate(m) && m.name === receiver);
  if (t.cause !== "not-a-value" || !agg) return;
  accept("error", diagMessage("loom.repository-unknown#aggregate", { receiver, verb }), {
    node: chain,
    code: "loom.repository-unknown",
  });
}

/** The names a built-in aggregate is not read by, each with the aggregate: its
 *  plural, which an author may declare, and its repository's own name. */
const BUILTIN_STORE_NAMES: ReadonlyMap<string, string> = new Map(
  BUILTIN_AGGREGATES.flatMap((b) => [
    [plural(b.name), b.name],
    [b.repository, b.name],
  ]),
);

/** `DeadLetters.all()`, where nothing is declared by that name: a built-in is
 *  read through its own name, as every aggregate is.  A read written that way is
 *  respelled to the repository by the macro layer and keeps its written name.
 *  Returns true when it refused. */
function refuseStoreName(
  node: PostfixChain | LValue,
  receiver: string,
  member: string,
  accept: ValidationAcceptor,
): boolean {
  const agg = BUILTIN_STORE_NAMES.get(receiver);
  const head = isLValue(node) ? node : node.head;
  if (!agg || (head as { $sourceName?: string }).$sourceName !== undefined) return false;
  if (!CONTRACT_VERBS.has(member) && !isRepoWriteName(member)) return false;
  const ctx = AstUtils.getContainerOfType(node, isBoundedContext);
  const declared = ctx?.members.some((m) => "name" in m && m.name === receiver);
  if (declared || foreignAggregate(node, receiver)) return false;
  if (localDeclarations(node, receiver).length > 0) return false;
  if (envForNode(node).resolve(receiver)) return false;
  accept("error", diagMessage("loom.repository-unknown#builtin", { receiver, member, agg }), {
    node,
    code: "loom.repository-unknown",
  });
  return true;
}

/** The shape rules over one `<Repo>.<verb>(…)` member call. */
function checkCall(
  ctx: BoundedContext,
  receiver: string,
  s: MemberSuffix,
  accept: ValidationAcceptor,
): void {
  const verb = s.member;
  const positional = (s.args ?? []).find((a: CallArg) => !a.name)?.value;
  const names = queryNamesOf(ctx);
  const kind = classifyRepoArg(positional, names);
  const ref = queryRefOf(positional)?.name ?? "";
  if (verb === "get" && kind === "criterion") {
    accept("error", diagMessage("loom.repo-get-criterion", { receiver, ref }), {
      node: s,
      code: "loom.repo-get-criterion",
    });
  }
  if (verb === "get" && kind === "retrieval") {
    accept("error", diagMessage("loom.repo-get-criterion#retrieval", { receiver, ref }), {
      node: s,
      code: "loom.repo-get-criterion",
    });
  }
  if (verb === "find" && kind === "retrieval") {
    accept("error", diagMessage("loom.repo-find-retrieval", { receiver, ref }), {
      node: s,
      code: "loom.repo-find-retrieval",
    });
  }
  // A handler's unknown `Name(…)` is `loom.workflow-run-unknown-retrieval`'s.
  const query = queryRefOf(positional);
  const unknownQuery =
    query && kind === "value" && AstUtils.getContainerOfType(s, isDomainService) !== undefined;
  if (verb === "all" && positional && (!query || unknownQuery)) {
    accept("error", diagMessage("loom.repo-all-arg", { receiver }), {
      node: s,
      code: "loom.repo-all-arg",
    });
  }
  if (s.sorted && verb === "all" && kind === "retrieval") {
    accept("error", diagMessage("loom.repo-sort-placement#retrieval", { receiver, ref }), {
      node: s,
      property: "sorted",
      code: "loom.repo-sort-placement",
    });
  } else if (s.sorted && !(verb === "all" && kind === "criterion")) {
    accept("error", diagMessage("loom.repo-sort-placement", { receiver, verb }), {
      node: s,
      property: "sorted",
      code: "loom.repo-sort-placement",
    });
  }
}

/** The in-memory multi-key sort (`xs.sortBy(sort: [a, b desc])`) takes the
 *  same `sort:` items as a repository `all`. */
const IN_MEMORY_SORT = "sortBy";

/** The reads an aggregate's name offers at `position`, as the contract table
 *  lists them. */
function readVerbsAt(position: RepoVerbPosition): string[] {
  const reads = REPOSITORY_CONTRACT.filter(
    (c) => c.face === "read" && c.positions.includes(position),
  );
  return [...new Set<string>(reads.map((c) => c.verb))];
}

/** The verb a wrong member most likely meant: the contract verb whose emitted
 *  method it spells (`getById` → `get`), else the nearest verb by name. */
function meantVerb(member: string, verbs: readonly string[]): string | undefined {
  const byMethod = REPOSITORY_CONTRACT.find((c) => c.method === member)?.verb;
  return byMethod && verbs.includes(byMethod) ? byMethod : nearestName(member, verbs);
}

/** A document's aggregates by name, built once per parse tree. */
const AGGREGATES_BY_ROOT = new WeakMap<AstNode, Map<string, Aggregate>>();

/** The aggregate called `name` in any context of the document.  Asked for
 *  every member call whose head is a local, hence the index. */
function foreignAggregate(node: AstNode, name: string): Aggregate | undefined {
  const root = AstUtils.findRootNode(node);
  let byName = AGGREGATES_BY_ROOT.get(root);
  if (!byName) {
    byName = new Map();
    for (const n of modelContents(root)) if (isAggregate(n)) byName.set(n.name, n);
    AGGREGATES_BY_ROOT.set(root, byName);
  }
  return byName.get(name);
}

/** Refuse `<Agg>.<member>(…)` / `<Repo>.<member>(…)` where the member names
 *  nothing those receivers answer.  `whole` is the call's expression when it is
 *  one (absent for a call statement). */
function checkStaticCall(
  node: AstNode,
  receiver: string,
  member: string,
  whole: PostfixChain | undefined,
  accept: ValidationAcceptor,
): void {
  const where = contextOf(node);
  if (!where) return;
  const aggregates = where.ctx.members.filter(isAggregate);
  let named = aggregates.find((a) => a.name === receiver);
  const agg = named ?? aggregates.find((a) => repositoryName(a.name) === receiver);
  // An aggregate of another context has no factory or rows here either, unless
  // this context declares something else by that name.
  if (!agg && !where.ctx.members.some((m) => "name" in m && m.name === receiver))
    named = foreignAggregate(node, receiver);
  const target = agg ?? named;
  if (!target || isFactoryMember(target, member)) return;
  const test = AstUtils.getContainerOfType(node, isTestBlock);
  const contextTest =
    test !== undefined && (isBoundedContext(test.target?.ref) || isBoundedContext(test.$container));
  const unitTest = test !== undefined && !contextTest;
  if (unitTest && CONTRACT_VERBS.has(member)) {
    // A unit test has no repository, so no contract verb renders in one.  A
    // local of the same name is the receiver instead.
    if (!envForNode(node).resolve(receiver))
      accept(
        "error",
        diagMessage("loom.repo-unknown-call#unit-test", {
          receiver,
          member,
          agg: target.name,
          ctx: where.ctx.name,
        }),
        { node, code: "loom.repo-unknown-call" },
      );
    return;
  }
  if (test) {
    // A call through the repository's name in a context test is
    // `loom.integration-repository-call`.
    if (!named && contextTest) return;
    if (isRepoVerbAt(member, "integration-test")) return;
  } else if (CONTRACT_VERBS.has(member)) {
    return;
  } else if (!named) {
    // Through the repository's name: a write by statement, and a read in the
    // positions whose own check names the method, are refused there.
    if (isRepoWriteName(member)) return;
    if (
      whole &&
      (AstUtils.getContainerOfType(node, isDomainService) !== undefined ||
        (AstUtils.getContainerOfType(node, isWorkflow) !== undefined &&
          isLetStmt(whole.$container)))
    )
      return;
    if (
      AstUtils.getContainerOfType(node, isAggregate) !== undefined ||
      AstUtils.getContainerOfType(node, isEntityPart) !== undefined ||
      AstUtils.getContainerOfType(node, isValueObject) !== undefined
    )
      return;
  }
  // A local, parameter or field of the same name is the receiver instead.
  if (envForNode(node).resolve(receiver)) return;
  for (let c: AstNode | undefined = node; c; c = c.$container) {
    if (isUi(c) || isTestE2E(c)) return;
  }
  const owner = target.$container;
  if (!agg && !aggregates.includes(target) && isBoundedContext(owner)) {
    accept(
      "error",
      diagMessage("loom.repo-unknown-call#foreign", {
        receiver,
        member,
        owner: owner.name,
        ctx: where.ctx.name,
      }),
      { node, code: "loom.repo-unknown-call" },
    );
    return;
  }
  const verbs = readVerbsAt(test ? "integration-test" : "body");
  const quoted = verbs.map((v) => `'${v}'`).join(", ");
  const offers =
    test && !contextTest
      ? "call 'create(…)' here — a unit test reads no repository"
      : `call 'create(…)' or read with ${quoted}`;
  const meant = test && !contextTest ? undefined : meantVerb(member, verbs);
  accept(
    "error",
    diagMessage("loom.repo-unknown-call", {
      receiver,
      member,
      agg: target.name,
      offers,
      instead: meant ? ` Write '${target.name}.${meant}(…)'.` : "",
    }),
    { node, code: "loom.repo-unknown-call" },
  );
}

export function checkRepoVerbs(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (isAssignOrCallStmt(node)) {
      const lv = node.target;
      if (
        !node.op &&
        lv.call &&
        !lv.thisRef &&
        lv.tail.length === 1 &&
        !refuseStoreName(lv, lv.head, lv.tail[0]!, accept)
      )
        checkStaticCall(lv, lv.head, lv.tail[0]!, undefined, accept);
    } else if (isPostfixChain(node)) {
      const s = node.suffixes[0];
      if (!isNameRef(node.head) || !s || !isMemberSuffix(s) || !s.call) {
        // `sort:` on any member call other than a repository's.
        for (const x of node.suffixes)
          if (isMemberSuffix(x) && x.sorted && x.member !== IN_MEMORY_SORT)
            accept(
              "error",
              diagMessage("loom.repo-sort-placement", { receiver: "", verb: x.member }),
              { node: x, property: "sorted", code: "loom.repo-sort-placement" },
            );
        continue;
      }
      const receiver = node.head.name;
      if (refuseStoreName(node, receiver, s.member, accept)) continue;
      checkStaticCall(node, receiver, s.member, node, accept);
      const ctx = isRepoReceiver(receiver, node);
      if (!ctx) {
        reportNotARepository(node, receiver, s, accept);
        if (s.sorted && s.member !== IN_MEMORY_SORT)
          accept("error", diagMessage("loom.repo-sort-placement", { receiver, verb: s.member }), {
            node: s,
            property: "sorted",
            code: "loom.repo-sort-placement",
          });
        continue;
      }
      if (
        s.member === "all" &&
        ((s.args ?? []).length > 0 || s.sorted) &&
        contextOf(node)?.inTest &&
        !ctx.members.some((m) => isRepository(m) && m.name === receiver) &&
        ctx.members.some((m) => isAggregate(m) && m.name === receiver)
      ) {
        accept("error", diagMessage("loom.repo-all-arg#integration-test", { receiver }), {
          node: s,
          code: "loom.repo-all-arg",
        });
      } else {
        // The author wrote the aggregate's name; the macro layer put the repository's.
        const written = (node.head as { $sourceName?: string }).$sourceName ?? receiver;
        checkCall(ctx, written, s, accept);
      }
    }
  }
}
