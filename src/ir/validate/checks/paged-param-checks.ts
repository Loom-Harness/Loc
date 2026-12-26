import { diagMessage } from "../../../diagnostics/messages.js";
import { snake } from "../../../util/naming.js";
import {
  controlForWireKey,
  PAGING_CONTROLS,
  type PagingControl,
  pagingControl,
} from "../../../util/paging-controls.js";
import { PAGED_QUERY_PARAMS, pagedReturn } from "../../stdlib/generics.js";
import type { BoundedContextIR, ExprIR, QueryHandlerIR, TypeIR } from "../../types/loom-ir.js";
import { eachContextBody } from "../../util/bodies.js";
import { requestRecordFor } from "../../util/handler-contracts.js";
import { pagingControls } from "../../util/paged-run.js";
import { walkExprDeep, walkWorkflowStmtExprsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

// ---------------------------------------------------------------------------
// Paged-read parameter collisions (`loom.paged-param-reserved`).  A `paged`
// read adds its own query parameters (`PAGED_QUERY_PARAMS`: page / pageSize /
// sort / dir) after the read's declared ones.  A declared parameter of the
// same name is two values for one HTTP query key, and a duplicate parameter in
// every generated repository / service / controller signature (TS2300, javac
// "already defined", Python "duplicate argument", a duplicate C# record
// property).  No emitter rename is honest — the query key IS the name — so it
// is refused as the modelling conflict it is.
//
// A model names the sort pair `sortKey` / `sortDir`, on a call and in a record, and
// the request carries them as `sort` / `dir`: all six names are reserved.
//
// Compared in snake form, not verbatim: Python and Elixir spell the paging
// control `page_size`, and .NET Pascal-cases the query record's properties,
// so `page_size` and `Dir` collide just as `pageSize` and `dir` do.
//
// The one exception is a field of the paged queryHandler's own `query` record
// (ruling 295): `page: int`, `pageSize: int`, `sortKey: string`, `sortDir: string`
// declare the controls themselves, and the route parses each key once.  There the
// query keys `sort` / `dir` are refused with the name to write.
//
// Three surfaces carry a paged read's parameters: a declared `T paged` find,
// the `findAllBy<Criterion>` find enrichment synthesizes for a paged
// queryHandler (its parameters are the CRITERION's), and the paged
// queryHandler itself (its parameters are the route's query keys).
// ---------------------------------------------------------------------------

const PAGED_RESERVED_BY_SNAKE: ReadonlyMap<string, string> = new Map(
  [...PAGED_QUERY_PARAMS, ...PAGING_CONTROLS].map((k) => [snake(k), k]),
);
const PAGED_RESERVED_LIST = [...PAGED_RESERVED_BY_SNAKE.values()].map((k) => `'${k}'`).join(", ");

/** The reserved paging key a parameter name collides with, or undefined. */
function pagedReservedKey(param: string): string | undefined {
  return PAGED_RESERVED_BY_SNAKE.get(snake(param));
}

export function validatePagedParamNames(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  for (const repo of ctx.repositories) {
    for (const find of repo.finds) {
      if (!pagedReturn(find.returnType)) continue;
      for (const p of find.params) {
        const key = pagedReservedKey(p.name);
        if (!key) continue;
        const criterion = find.synthesized ? find.criterionRef?.name : undefined;
        diags.push({
          severity: "error",
          code: "loom.paged-param-reserved",
          message: criterion
            ? diagMessage("loom.paged-param-reserved#criterion", {
                name: criterion,
                findName: find.name,
                param: p.name,
                key,
                reserved: PAGED_RESERVED_LIST,
              })
            : diagMessage("loom.paged-param-reserved#find", {
                name: repo.name,
                findName: find.name,
                param: p.name,
                key,
                reserved: PAGED_RESERVED_LIST,
              }),
          source: `${ctx.name}/${repo.name}.${find.name}`,
        });
      }
    }
  }
  for (const h of ctx.queryHandlers ?? []) {
    if (!h.returnType || !pagedReturn(h.returnType)) continue;
    const report = (message: string): void => {
      diags.push({
        severity: "error",
        code: "loom.paged-param-reserved",
        message,
        source: `${ctx.name}/${h.name}`,
      });
    };
    // A hand-written (`extern`) body takes the controls its request declares, under
    // the names every model writes.
    if (h.extern) {
      for (const p of h.params) {
        const rec = requestRecordFor(p.type, ctx);
        for (const f of rec?.fields ?? [p]) {
          const control = controlForWireKey(f.name);
          if (control)
            report(
              diagMessage("loom.paged-param-reserved#wire-word", {
                name: h.name,
                field: f.name,
                control,
              }),
            );
        }
      }
      continue;
    }
    const controls = pagingControls(h);
    for (const p of h.params) {
      // A `query` record param rides the query string field by field, so each
      // field is a query key of its own.
      const rec = requestRecordFor(p.type, ctx);
      const name = h.name;
      if (!rec) {
        const key = pagedReservedKey(p.name);
        if (key)
          report(
            diagMessage("loom.paged-param-reserved#query-handler", {
              name,
              param: p.name,
              key,
              reserved: PAGED_RESERVED_LIST,
            }),
          );
        continue;
      }
      const declared = new Set<string>();
      for (const f of rec.fields) {
        const key = pagedReservedKey(f.name);
        if (!key) continue;
        const field = f.name;
        const record = rec.name;
        const control = pagingControl(key);
        const meant = controlForWireKey(key);
        if (meant)
          report(
            diagMessage("loom.paged-param-reserved#wire-word", { name, field, control: meant }),
          );
        else if (!control || f.name !== key)
          report(
            diagMessage("loom.paged-param-reserved#query-record", {
              name,
              record,
              field,
              key,
              reserved: PAGED_RESERVED_LIST,
            }),
          );
        else if (!controls.includes(control))
          report(diagMessage("loom.paged-param-reserved#no-sort", { name, record, field }));
        else if (f.default || !isControlType(control, f.type))
          report(
            diagMessage("loom.paged-param-reserved#control-type", {
              name,
              record,
              field,
              type: CONTROL_TYPE[control],
            }),
          );
        declared.add(f.name);
      }
      const read = controlReadIn(ctx, h, p.name, declared);
      if (read)
        report(
          diagMessage("loom.paged-param-reserved#control-read", {
            name,
            param: p.name,
            field: read,
          }),
        );
    }
  }
}

/** What a paging control is declared as in a query record, optional or not. */
const CONTROL_TYPE: Readonly<Record<PagingControl, string>> = {
  page: "int",
  pageSize: "int",
  sortKey: "string",
  sortDir: "string",
};

function isControlType(control: PagingControl, type: TypeIR): boolean {
  const t = type.kind === "optional" ? type.inner : type;
  return t.kind === "primitive" && t.name === CONTROL_TYPE[control];
}

/** The first of the record's `controls` the body reads: the paged read already
 *  takes them, and the record the body sees holds the other fields only. */
function controlReadIn(
  ctx: BoundedContextIR,
  h: QueryHandlerIR,
  param: string,
  controls: ReadonlySet<string>,
): string | undefined {
  let found: string | undefined;
  const visit = (e: ExprIR): void => {
    if (e.kind !== "member" || !controls.has(e.member)) return;
    if (e.receiver.kind === "ref" && e.receiver.name === param) found ??= e.member;
  };
  eachContextBody(ctx, {}, (b) => {
    if (b.decl !== h) return;
    if (b.form === "workflow") for (const st of b.stmts) walkWorkflowStmtExprsDeep(st, visit);
    else if (b.kind === "handler-answer" && b.form === "expr") walkExprDeep(b.expr, visit);
  });
  return found;
}
