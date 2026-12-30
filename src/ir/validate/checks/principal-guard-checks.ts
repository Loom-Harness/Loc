// -------------------------------------------------------------------------
// Principal-stamp and `requires`-guard-without-auth rejections — the two
// codes (plus the sibling `requires`-guard gate) that refuse a
// principal-reading construct on a deployable with no auth.  Split out of
// system-checks.ts by packet 2.6 (wave-2) — mechanical move, no logic
// change.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { platformFamily } from "../../../language/validators/data/platform-rules.js";
import { platformBackendOwnedBy } from "../../../util/target-capabilities.js";
import { isTenancyStampAssignment } from "../../enrich/stream-tenancy.js";
import type {
  BoundedContextIR,
  DeclaredSystemIR,
  EnrichedAggregateIR,
  ExprIR,
  StmtIR,
  SystemIR,
  WorkflowStmtIR,
} from "../../types/loom-ir.js";
import { loweredFind, loweredProjectionQuery } from "../../types/lowered.js";
import type { OriginRef } from "../../types/origin.js";
import { type BodyExclusions, eachContextBody } from "../../util/bodies.js";
import { fieldMask } from "../../util/mask-of.js";
import { isDocumentShaped, resolveDataSourceConfig } from "../../util/resolve-datasource.js";
import { stampValueReadsAggregate } from "../../util/stamp-self-read.js";
import { walkExprDeep, walkStmtExprsDeep, walkWorkflowStmtChildren } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

// ---------------------------------------------------------------------------
// Lifecycle-stamp rejections.
//
// TWO codes, neither backend-named.  The body reads only `dep.auth`,
// `sys.user` and `agg.persistedAs` — facts about the MODEL — and never
// consults a backend capability; the per-backend stamp mechanisms (Java
// `_stampOnCreate`, .NET EF `AuditableInterceptor`, node Hono
// `_stampOnCreate`, python pre-persist, Elixir Ecto `put_change`) only select
// a message noun.
//
// Both arms are permanent language rules, not gaps waiting on a port:
//
//   * a principal stamp on a deployable with no auth has NO PRINCIPAL TO READ.
//     No backend can implement that; the message says how to fix it (add
//     `auth: required`, or use a non-principal stamp).
//   * a stamp on an event-sourced aggregate contradicts the storage model —
//     stamps mutate state fields, and an event-sourced aggregate's state is
//     FOLDED FROM ITS EVENT STREAM.
//
// They stay SPLIT rather than merged into one `loom.stamp-invalid`: the two
// failures have different fixes, so a caller matching on identity must be able
// to tell them apart.  `-invalid` marks "impossible or refused", and a target
// name never belongs in a code identity — it becomes a lie the day that target
// supports it.
//
// A third code, `loom.stamp-reads-aggregate-unsupported`, IS a backend gap
// rather than a language rule: it refuses the single (family, shape) cell —
// Elixir, document-shaped — whose stamp site has no record to evaluate a
// self-reading stamp value against.  It is scoped to exactly that cell, so it
// lifts by deleting one arm when that seam binds the record.
// ---------------------------------------------------------------------------

/** The noun for the missing request principal.  Elixir says "principal
 *  (request actor)"; every other family says "principal".  A message detail —
 *  deliberately NOT part of any code identity. */

const PRINCIPAL_NOUN: Readonly<Record<string, string>> = {
  elixir: "principal (request actor)",
};

/** Backend families whose deployables carry lifecycle stamps at all. */

const STAMP_FAMILIES: readonly string[] = ["java", "dotnet", "node", "python", "elixir"];

export function validateStampSupport(sys: SystemIR, diags: LoomDiagnostic[]): void {
  const ctxByName = new Map<string, BoundedContextIR>();
  for (const m of sys.subdomains) for (const c of m.contexts) ctxByName.set(c.name, c);
  for (const dep of sys.deployables) {
    const family = platformFamily(dep.platform);
    if (family === undefined || !STAMP_FAMILIES.includes(family)) continue;
    const principalNoun = PRINCIPAL_NOUN[family] ?? "principal";
    const authed = !!(dep.auth?.required && sys.user);
    for (const ctxName of dep.contextNames) {
      const ctx = ctxByName.get(ctxName);
      if (!ctx) continue;
      for (const agg of ctx.aggregates) {
        const enriched = agg as EnrichedAggregateIR;
        const stamps = enriched.contextStamps ?? [];
        if (stamps.length === 0) continue;
        const usesPrincipal = stamps.some((r) =>
          r.assignments.some((a) => readsPrincipal(a.value)),
        );
        if (usesPrincipal && !authed) {
          diags.push({
            severity: "error",
            message: diagMessage("loom.stamp-principal-without-auth", {
              dep: dep.name,
              family,
              ctxName,
              name: agg.name,
              principalNoun,
            }),
            source: `${sys.name}/${dep.name}`,
            origin: dep.origin,
            code: "loom.stamp-principal-without-auth",
          });
        }
        // The `tenantOwned` capability's own `tenantId` stamp is
        // not a lifecycle stamp on an event-sourced aggregate: it stamps the
        // stream's tenant METADATA when the stream is created (see
        // `stream-tenancy.ts`).  Every other stamp would mutate folded state;
        // one a capability brought is `loom.capability-event-sourced`'s.
        const lifecycleStamps = stamps
          .flatMap((r) => r.assignments)
          .filter((a) => !a.capability && !isTenancyStampAssignment(enriched, a));
        if (enriched.persistedAs === "eventLog" && lifecycleStamps.length > 0) {
          diags.push({
            severity: "error",
            message: diagMessage("loom.stamp-on-event-sourced-invalid", {
              dep: dep.name,
              family,
              ctxName,
              name: agg.name,
            }),
            source: `${sys.name}/${dep.name}`,
            origin: dep.origin,
            code: "loom.stamp-on-event-sourced-invalid",
          });
        }
        // A backend whose document write seam merges a document aggregate's
        // stamps into the request attrs before any struct exists has no record
        // for a stamp value reading the aggregate to read.  Every other
        // (family, shape) cell evaluates it against the instance being
        // persisted.
        if (
          platformBackendOwnedBy(
            dep.platform,
            "stamp:reads-aggregate@document",
            "loom.stamp-reads-aggregate-unsupported",
          )
        ) {
          const selfRead = documentStampSelfRead(enriched, ctx, sys);
          if (selfRead) {
            diags.push({
              severity: "error",
              message: diagMessage("loom.stamp-reads-aggregate-unsupported", {
                dep: dep.name,
                family,
                ctxName,
                name: agg.name,
                field: selfRead.field,
              }),
              source: `${sys.name}/${dep.name}`,
              origin: dep.origin,
              code: "loom.stamp-reads-aggregate-unsupported",
            });
          }
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// A `requires` that reads `currentUser`, on a deployable with NO AUTH.
//
// The third sibling of a rule that already exists twice: a principal-reading
// `filter` is refused (`loom.context-filter-no-principal`) and so
// is a principal-reading `stamp` (`loom.stamp-principal-without-auth`), for the
// same reason — with no auth there is no request-scoped principal, so the
// clause is not unimplemented, it is unimplementable.  The GUARD was missed,
// and it is the one that EMITS.
//
// Measured on `main` before adding this, from ordinary Loom (an `operation`
// carrying `requires currentUser.role == editor`, on a deployable with no
// `auth:` and no system `user {}`):
//
//   node    if (!(currentUser.role === "editor")) throw new ForbiddenError(…)
//           → tsc: error TS2304: Cannot find name 'currentUser'
//   python  if not (currentUser.role == editor):        ← `publish_doc` binds no such name
//   .NET    if (!(currentUser.Role == "editor"))          ← the handler holds only `_repo`
//   java    if (!(Objects.equals(currentUser.role(), …))) ← likewise in the service
//
// i.e. a FREE IDENTIFIER in the emitted source: the generated project does not
// compile.  `ddd parse` reported `0 error(s), 0 warning(s)`.
//
// WHY it comes out unbound is the part that also decides how to detect it.
// With no auth there is nothing for lowering to resolve `currentUser` against,
// so the ref lands as `refKind: "unknown"` carrying the source name — and each
// backend's renderer prints an unknown ref verbatim.  So the principal test
// here CANNOT be `exprUsesCurrentUser` alone: that asks for
// `refKind === "current-user"`, which is exactly the shape this case fails to
// produce.  Both spellings must count — the resolved one (a system that
// declares `user {}` while this deployable opts out of `auth:`) and the
// unresolved one (no auth anywhere).  Testing only the resolved kind reports
// the harmless half and misses the half that does not compile.
//
// Every principal-reading gate site is covered rather than just the one that
// was found: operation / create / destroy bodies, `find … requires`, and a
// query-time projection's `requires`.  Covering one site would repeat the
// original mistake — the filter and stamp rules were each written for the site
// in front of whoever wrote them, which is why the guard went missing.
// ---------------------------------------------------------------------------

/** Backend families that render a `requires` gate at all (the frontends
 *  consume the wire shape and run no domain guard). */

const GUARD_FAMILIES: readonly string[] = ["java", "dotnet", "node", "python", "elixir"];

/** True when this expression reads the request principal — under EITHER
 *  lowering.  See the note above: with no auth the ref never resolves, so the
 *  `refKind`-only test is blind to precisely the failing case.
 *
 *  Shared by BOTH rules in this file.  The stamp arm used
 *  `exprUsesCurrentUser` (the resolved spelling only) and so had the same
 *  blind spot, in its worst case: `timestamped` / `attributed` with no `user {}` block at all
 *  passed validation and emitted a Hono backend with 19 `tsc` errors (TS2304
 *  on an undefined `currentUser`, plus a phantom `Ids.UserId` that
 *  `domain/ids.ts` never exports), while the strictly BETTER model —
 *  `timestamped` / `attributed` + `user {}` + no `auth: required` — was correctly rejected.
 *  Adding auth configuration turned a clean parse into an error.  One
 *  predicate for both arms is what keeps that from drifting apart again. */

function readsPrincipal(e: ExprIR | undefined): boolean {
  let found = false;
  walkExprDeep(e, (node) => {
    if (node.kind !== "ref") return;
    // A parameter, local or field that is named so is a value of its own.
    if (
      node.refKind === "current-user" ||
      (node.refKind === "unknown" && node.name === "currentUser")
    )
      found = true;
  });
  return found;
}

/** The bodies a request runs, which read its caller; `requires` lines of the
 *  aggregate's own actions are reported as gates. */
const NO_CALLER_OF_THEIR_OWN: BodyExclusions = {
  expr: "a gate, mask, stamp or filter has its own rule",
  test: "a test names the caller it acts as",
  applier: "a fold reads its event",
  observer: "an observer reads the cause of a change, which stands without a caller",
  "read-observer": "an observer reads the cause of a read, which stands without a caller",
  "projection-fold": "a fold reads its event",
  "workflow-reactor": "an event or a timer starts it, and it has no caller on any deployable",
};

/** Whether `s` reads the caller of the request, outside a `with currentUser =`
 *  block, which names its own. */
function stmtReadsCaller(s: StmtIR | WorkflowStmtIR, form: "stmts" | "workflow"): boolean {
  let found = false;
  const expr = (e: ExprIR): void => {
    found ||= readsPrincipal(e);
  };
  if (form === "stmts") {
    walkStmtExprsDeep(s as StmtIR, expr);
    return found;
  }
  const st = s as WorkflowStmtIR;
  walkWorkflowStmtChildren(st, {
    expr,
    workflowStmt: (c) => {
      if (st.kind !== "with-user") found ||= stmtReadsCaller(c, "workflow");
    },
  });
  return found;
}

export function validateGuardPrincipalWithoutAuth(
  sys: DeclaredSystemIR,
  diags: LoomDiagnostic[],
): void {
  const ctxByName = new Map<string, BoundedContextIR>();
  for (const m of sys.subdomains) for (const c of m.contexts) ctxByName.set(c.name, c);
  for (const dep of sys.deployables) {
    const family = platformFamily(dep.platform);
    if (family === undefined || !GUARD_FAMILIES.includes(family)) continue;
    // The same `authed` test the stamp and filter rules use: a deployable is
    // principal-bearing only when it opts in AND the system declares the
    // identity shape the claim is read off.
    if (dep.auth?.required && sys.user) continue;
    const principalNoun = PRINCIPAL_NOUN[family] ?? "principal";

    const report = (ctxName: string, site: string): void => {
      diags.push({
        severity: "error",
        message: diagMessage("loom.guard-principal-without-auth", {
          dep: dep.name,
          family,
          ctxName,
          site,
          principalNoun,
        }),
        source: `${sys.name}/${dep.name}`,
        origin: dep.origin,
        code: "loom.guard-principal-without-auth",
      });
    };

    for (const ctxName of dep.contextNames) {
      const ctx = ctxByName.get(ctxName);
      if (!ctx) continue;
      for (const agg of ctx.aggregates) {
        for (const [kind, actions] of [
          ["operation", agg.operations],
          [
            "operation",
            agg.parts.flatMap((p) =>
              p.operations.map((o) => ({ ...o, name: `${p.name}.${o.name}` })),
            ),
          ],
          ["create", agg.creates ?? []],
          ["destroy", agg.destroys ?? []],
        ] as const) {
          for (const op of actions) {
            const guarded = (op.statements ?? []).some(
              (s) => s.kind === "requires" && readsPrincipal(s.expr),
            );
            // A canonical lifecycle action's synthesised `name` IS its keyword,
            // so this reads `create Doc.create` / `destroy Doc.archive` /
            // `operation Doc.publish` without a special case.
            if (guarded) report(ctxName, `${kind} ${agg.name}.${op.name}`);
          }
        }
      }
      eachContextBody(ctx, NO_CALLER_OF_THEIR_OWN, (b) => {
        if (b.form !== "stmts" && b.form !== "workflow") return;
        const { form } = b;
        const read = (b.stmts as readonly (StmtIR | WorkflowStmtIR)[]).some(
          (s) => !(b.aggregate && s.kind === "requires") && stmtReadsCaller(s, form),
        );
        if (!read) return;
        diags.push({
          severity: "error",
          message: diagMessage("loom.guard-principal-without-auth#body", {
            dep: dep.name,
            body: b.source,
          }),
          source: `${sys.name}/${dep.name}`,
          origin: (b.decl as { origin?: OriginRef }).origin ?? dep.origin,
          code: "loom.guard-principal-without-auth",
        });
      });
      for (const repo of ctx.repositories) {
        for (const f of repo.finds) {
          if (readsPrincipal(loweredFind(f).requires))
            report(ctxName, `find ${repo.name}.${f.name}`);
        }
      }
      // A query-time projection's gate is the twin of `FindIR.requires`, and
      // lives on its comprehension rather than on the projection itself.
      for (const p of ctx.projections ?? []) {
        if (readsPrincipal(p.query && loweredProjectionQuery(p.query).requires))
          report(ctxName, `projection ${p.name}`);
      }
      // A `mask unless` predicate is the READ-side sibling of a `requires`
      // gate: a caller check over `currentUser` (docs/auth.md § "mask unless").
      // With no principal it cannot be evaluated — the field would redact for
      // every caller, and the emitted redaction names a principal accessor the
      // project does not carry (.NET CS1061 on `RequestContext.CurrentUser`,
      // java's missing `auth` package, python's import of an absent module).
      const maskOwners = [
        ...ctx.aggregates.map((a) => ({ name: a.name, fields: a.fields })),
        ...(ctx.projections ?? []).map((p) => ({ name: p.name, fields: p.stateFields })),
      ];
      for (const agg of maskOwners) {
        for (const f of agg.fields) {
          if (!readsPrincipal(fieldMask(f))) continue;
          diags.push({
            severity: "error",
            message: diagMessage("loom.field-mask-principal-without-auth", {
              dep: dep.name,
              family,
              ctxName,
              field: `${agg.name}.${f.name}`,
              principalNoun,
            }),
            source: `${sys.name}/${dep.name}`,
            origin: f.origin ?? dep.origin,
            code: "loom.field-mask-principal-without-auth",
          });
        }
      }
    }
  }
}

/** The first lifecycle stamp assignment of a `shape: document` aggregate whose
 *  value reads the aggregate — the use of `stamp:reads-aggregate@document`. */
export function documentStampSelfRead(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  sys: SystemIR,
): { field: string } | undefined {
  if (!isDocumentShaped(agg, resolveDataSourceConfig(agg, ctx, sys))) return undefined;
  return (agg.contextStamps ?? [])
    .flatMap((r) => r.assignments)
    .find((a) => stampValueReadsAggregate(a.value));
}
