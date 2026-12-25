// The tables a folded projection is stored in.
//
// One, unless the projection folds shared events beside tenant events.  Its rows
// are then a tenant's, and what the shared events say is stored once, for every
// tenant, in a table of its own (`<P>Shared`), keyed by the projection's key:
//
//   - each part is a fold of its own, over its own events and its own fields; the
//     shared one carries no tenant (`foldTenancyFor` answers undefined);
//   - a read takes the tenant's rows and lays the shared fields beside them by key
//     (docs/tenancy.md → "Folded projections"), so a shared event costs one
//     write however many tenants there are, and a tenant whose row comes later
//     still sees it;
//   - a key only a shared event has touched is no tenant's row, so no read shows it.
//
// Every place that names, creates, writes or renames a fold's table goes through
// the parts; the wire shape, the gates and the masks are the whole projection's.

import type { ExprIR, FieldIR, ProjectionIR, ProjectionOnIR, StmtIR } from "../types/loom-ir.js";
import { isMaterializedProjection } from "../types/loom-ir.js";
import { loweredProjectionOn } from "../types/lowered.js";
import { walkStmtExprsDeep, walkStmtsDeep } from "../util/walk.js";
import { isServerSourcedDefault } from "./server-default.js";

export interface FoldParts {
  /** The rows a read answers: the tenant's, or every row of an unsplit fold. */
  readonly own: ProjectionIR;
  /** What shared events fill, once for every tenant. */
  readonly shared?: ProjectionIR;
}

const assignedField = (st: StmtIR): string | undefined =>
  st.kind === "assign" || st.kind === "add" || st.kind === "remove"
    ? st.target.segments[st.target.segments.length - 1]
    : undefined;

function writtenFields(h: ProjectionOnIR): Set<string> {
  const out = new Set<string>();
  for (const top of loweredProjectionOn(h).statements)
    walkStmtsDeep(top, (st) => {
      const field = assignedField(st);
      if (field !== undefined) out.add(field);
    });
  return out;
}

const isShared = (p: ProjectionIR, h: ProjectionOnIR): boolean =>
  p.foldSharedEvents?.includes(h.event) ?? false;

/** The fields the shared events of `p` write. */
function sharedFieldNames(p: ProjectionIR): Set<string> {
  return new Set(p.handlers.filter((h) => isShared(p, h)).flatMap((h) => [...writtenFields(h)]));
}

export function foldParts(p: ProjectionIR): FoldParts {
  if (!p.foldSharedEvents?.length || !isMaterializedProjection(p)) return { own: p };
  const fields = sharedFieldNames(p);
  const part = (shared: boolean): ProjectionIR => {
    const { foldSharedEvents: _events, foldTenantClaim, ...rest } = p;
    return {
      ...rest,
      name: shared ? `${p.name}Shared` : p.name,
      stateFields: p.stateFields.filter(
        (f) => f.name === p.correlationField || fields.has(f.name) === shared,
      ),
      handlers: p.handlers.filter((h) => isShared(p, h) === shared),
      ...(shared || foldTenantClaim === undefined ? {} : { foldTenantClaim }),
    };
  };
  return { own: part(false), shared: part(true) };
}

/** The part of `p` that handler `h` folds into. */
export function foldPartOf(p: ProjectionIR, h: ProjectionOnIR): ProjectionIR {
  const { own, shared } = foldParts(p);
  return shared && isShared(p, h) ? shared : own;
}

/** Every folded projection among `projections` as the tables that store it. */
export function foldTables(projections: readonly ProjectionIR[]): ProjectionIR[] {
  return projections.filter(isMaterializedProjection).flatMap((p) => {
    const { own, shared } = foldParts(p);
    return shared ? [own, shared] : [own];
  });
}

/** Why a projection cannot be split into its two parts. */
export type FoldSplitProblem =
  /** Tenant and shared events both write `field`: its value would depend on the
   *  order they arrive in. */
  | { kind: "both"; field: string }
  /** The handler reads a field the other part holds. */
  | { kind: "read"; handler: ProjectionOnIR; field: string; readsShared: boolean }
  /** The field's start is read from the clock or the caller, and a shared field
   *  no event has filled is started at each read. */
  | { kind: "start"; field: string };

export function foldSplitProblems(p: ProjectionIR): FoldSplitProblem[] {
  if (!p.foldSharedEvents?.length) return [];
  const shared = sharedFieldNames(p);
  const own = new Set(
    p.handlers.filter((h) => !isShared(p, h)).flatMap((h) => [...writtenFields(h)]),
  );
  const both = new Set([...shared].filter((f) => own.has(f)));
  const out: FoldSplitProblem[] = [...both].map((field) => ({ kind: "both", field }));
  const columns = new Set(
    p.stateFields.map((f) => f.name).filter((f) => f !== p.correlationField && !both.has(f)),
  );
  for (const handler of p.handlers) {
    const inShared = isShared(p, handler);
    const read = new Set<string>();
    for (const st of loweredProjectionOn(handler).statements)
      walkStmtExprsDeep(st, (e) => {
        const field = ownFieldRead(e);
        if (field !== undefined && columns.has(field) && shared.has(field) !== inShared)
          read.add(field);
      });
    for (const field of read)
      out.push({ kind: "read", handler, field, readsShared: shared.has(field) });
  }
  const started = (f: FieldIR): boolean =>
    shared.has(f.name) && f.default !== undefined && isServerSourcedDefault(f.default);
  for (const f of p.stateFields.filter(started)) out.push({ kind: "start", field: f.name });
  return out;
}

/** The row field `e` reads, bare or through `this`. */
function ownFieldRead(e: ExprIR): string | undefined {
  if (e.kind === "ref" && e.refKind === "this-prop") return e.name;
  if (e.kind === "member" && e.receiver.kind === "this") return e.member;
  return undefined;
}
