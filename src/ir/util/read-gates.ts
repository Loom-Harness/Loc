import { PLAIN_FIND_FLAGS } from "../types/loom-ir.js";

// The aggregate's canonical LIST and BY-ID reads, and the gate on them.
//
// Every aggregate serves one list endpoint (`GET /<aggs>`), backed by the
// repository find named `all`.  That find is USUALLY the one enrichment injects
// (`ensureFindAll`), but an author may declare their own — and theirs wins.
// Who may read the aggregate is declared once, in the context's policy block:
//
//     policy { read Order requires currentUser.role == admin }
//
// and enrichment (`applyPolicyReadGates`) puts that gate on `all` (and on every
// declared find), so every route reads it from the one carrier, `requires`.
//
// Node and .NET picked the gate up for free because they emit a route per
// repository find and `all` is just another entry in that list.  Java, Python
// and Elixir each special-case `all` OUT of their declared-find loop — it has a
// bespoke route shape (paging controls, the `<Agg>Paged` envelope, `index`) —
// and each then emitted that bespoke route without ever consulting the find's
// `requires`.  The gate parsed, validated, lowered, and reached three emitters
// that read every other field on the find except that one.  Result: the same
// `.ddd` served the list 403-gated on two backends and wide open on three.
//
// The failure is structural, not a typo repeated three times: "the list read"
// was a concept each backend re-derived inline with its own predicate.  So it
// gets ONE derivation here that every backend consults, and a backend that
// forgets to call it is visibly missing a call rather than invisibly missing a
// field read.
//
// Derive, don't stamp (CLAUDE.md): a pure function of the repository's finds,
// computed at each emission site.

import type { ExprIR, FindIR, RepositoryIR, SystemIR } from "../types/loom-ir.js";
import { type LoweredFindIR, loweredFind } from "../types/lowered.js";

/** The repository find backing the aggregate's list endpoint — the
 *  enrichment-injected `all`, or the author's own `find all(...)` when they
 *  declared one (theirs wins, per `ensureFindAll`). */
export function listReadFind(repo: RepositoryIR | undefined): FindIR | undefined {
  return repo?.finds.find((f) => f.name === "all");
}

/** The authorization gate on the list endpoint: the aggregate's
 *  `policy { read X requires … }` gate, when its context declares one.
 *
 *  `undefined` when there is none — EXCEPT under `enforcement: denyByDefault`
 *  on an `auth: required` backend, where enrichment stamps the deny gate on
 *  `all` (`defaultDenied`) and the validator warns
 *  `loom.default-deny-list-ungated` until the author writes the policy line.
 *  The emitted route must evaluate this BEFORE the query and answer 403 on
 *  failure, exactly as a named find's gate does. */
export function listReadGate(repo: RepositoryIR | undefined): ExprIR | undefined {
  return loweredFind(listReadFind(repo))?.requires;
}

// ── The by-id read ──────────────────────────────────────────────────────────
//
// Every non-abstract aggregate also serves `GET /<aggs>/{id}`.  The route is
// compiler-derived, and it is gated by the same policy line as the list read:
// `policy { read X requires … }` covers every read of X.

/** The find that carries `GET /<aggs>/{id}`'s gate: when the aggregate has a
 *  `policy { read X requires … }` gate, a synthesised by-id find carrying it
 *  (read off the list read `all`, which enrichment gave the same gate); else, when the repository is
 *  `readsDefaultDenied`, a synthesised by-id find whose gate is the DENY
 *  literal, so the route fails closed (403) on every backend.  A synthesised
 *  one is never in `repo.finds`: it owns no route or repository method of its
 *  own, it only carries the by-id route's gate. */
/** The name of the by-id read's find (`byIdRouteFind`), which its 403 detail
 *  spells: `Forbidden: find byId`. */
export const BY_ID_FIND_NAME = "byId";

export function byIdRouteFind(repo: RepositoryIR | undefined): FindIR | undefined {
  if (!repo) return undefined;
  const listRead = listReadFind(repo);
  const policyGate = listRead?.defaultDenied ? undefined : loweredFind(listRead)?.requires;
  if (!policyGate && !repo.readsDefaultDenied) return undefined;
  const idType = { kind: "id", targetName: repo.aggregateName } as const;
  const byId: LoweredFindIR = {
    ...PLAIN_FIND_FLAGS,
    name: BY_ID_FIND_NAME,
    params: [{ name: "id", type: idType }],
    returnType: {
      kind: "optional",
      inner: { kind: "entity", name: repo.aggregateName, declKind: "aggregate" },
    },
    requires: policyGate ? structuredClone(policyGate) : DEFAULT_DENY_GATE(),
    synthesized: true,
    ...(policyGate ? {} : { defaultDenied: true }),
  };
  return byId;
}

/** The synthesised deny gate (`false`) stamped on an undeclared read under
 *  `denyByDefault` (M-T3.19).  A fresh node per call — IR nodes are not shared. */
export const DEFAULT_DENY_GATE = (): ExprIR => ({ kind: "literal", lit: "bool", value: "false" });

/** True for a gate that can never allow — the literal `false` (the
 *  synthesised {@link DEFAULT_DENY_GATE}, or an author's `requires false`).
 *  Two backends' compilers fold a literal condition (C#'s CS0162 unreachable
 *  code under `/warnaserror`; Elixir 1.18's typing violation under
 *  `--warnings-as-errors`), so their gate sites spell this one opaquely. */
export function isAlwaysDenyGate(gate: ExprIR | undefined): boolean {
  return !!gate && gate.kind === "literal" && gate.lit === "bool" && gate.value === "false";
}

/** Contexts whose compiler-derived reads fail closed: those hosted by an
 *  `auth: required` deployable of a system in `enforcement: denyByDefault`.
 *  ONE derivation, read by enrichment (which stamps `readsDefaultDenied`) and
 *  by `validateDefaultDeny` (which scopes its diagnostics), so the runtime 403
 *  and the build warning cover exactly the same reads. */
export function defaultDenyGuardedContexts(sys: SystemIR): Set<string> {
  const out = new Set<string>();
  if (sys.auth?.enforcement !== "denyByDefault") return out;
  for (const d of sys.deployables) {
    if (!d.auth?.required) continue;
    for (const cn of d.contextNames) out.add(cn);
  }
  return out;
}
