// -------------------------------------------------------------------------
// Declarations one deployable's contexts share, where a frozen backend writes a
// copy per context (`loom.hosted-type-name-collision`).
//
// A root-level payload-family record and a built-in type are one declaration
// each, so hosting two contexts that see them is not a name collision.  Some
// emissions gather their declarations from every hosted context without telling
// the copies apart:
//
//   - the built-in parse service: each context that parses text gets its own
//     `TextParser`, and the .NET and Python projects do not keep the two apart;
//   - the record a permission query answers (`CanResult`), written once per
//     context;
//   - a command route's `create` parameter typed by the record: the workflows
//     file declares the record's request schema once per hosted context;
//   - a `T or E` result two contexts answer from an entry point: one project
//     owns the result type and the other does not
//     reference it.
//
// Each is refused here with the fix that generates.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { backendPlatformNames, factsFor } from "../../../platform/metadata.js";
import { CAN_RESULT } from "../../../util/builtin-type-names.js";
import { PARSE_SERVICE } from "../../../util/parse-methods.js";
import { workflowRequestParams } from "../../plan/workflow-request.js";
import { unionInstanceName } from "../../stdlib/unions.js";
import {
  type BoundedContextIR,
  type DeployableIR,
  type TypeIR,
  workflowEmitsCommandRoute,
} from "../../types/loom-ir.js";
import { entryResult } from "../../util/entry-result.js";
import {
  commandCreateEntryResult,
  commandCreateResult,
} from "../../util/workflow-command-route.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** The declared name a parameter type ends in, through its list / optional
 *  wrappers. */
function recordName(t: TypeIR): string | undefined {
  if (t.kind === "array") return recordName(t.element);
  if (t.kind === "optional") return recordName(t.inner);
  return t.kind === "entity" ? t.name : undefined;
}

/** The `T or E` results `ctx`'s routed entry points answer, by union name. */
function answeredResults(ctx: BoundedContextIR): { union: string; entry: string }[] {
  const out: { union: string; entry: string }[] = [];
  const add = (t: TypeIR | undefined, entry: string): void => {
    if (t?.kind === "union") out.push({ union: unionInstanceName(t.variants), entry });
  };
  for (const h of [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])])
    if (entryResult(h)) add(h.returnType, h.name);
  for (const wf of ctx.workflows)
    if (commandCreateEntryResult(wf)) add(commandCreateResult(wf)?.type, wf.name);
  return out;
}

export function validateHostedSharedRecords(
  sysName: string,
  dep: DeployableIR,
  hosted: readonly BoundedContextIR[],
  seen: Set<string>,
  diags: LoomDiagnostic[],
): void {
  if (hosted.length < 2 || !backendPlatformNames().includes(dep.platform)) return;
  if (!factsFor(dep.platform)?.frozen) return;
  const report = (id: string, source: string, message: string): void => {
    if (seen.has(id)) return;
    seen.add(id);
    diags.push({ severity: "error", message, source, code: "loom.hosted-type-name-collision" });
  };
  const parsing = hosted.filter((c) => c.domainServices.some((s) => s.name === PARSE_SERVICE));
  if (parsing.length > 1) {
    const [first, second] = parsing as [BoundedContextIR, BoundedContextIR];
    report(
      `parse-library/${first.name}/${second.name}`,
      `${sysName}/${second.name}/${PARSE_SERVICE}`,
      diagMessage("loom.hosted-type-name-collision#parse-library", {
        ctxName: second.name,
        first: first.name,
        deployable: dep.name,
      }),
    );
  }
  const answering = hosted.filter((c) => c.payloads.some((p) => p.name === CAN_RESULT));
  if (answering.length > 1) {
    const [first, second] = answering as [BoundedContextIR, BoundedContextIR];
    report(
      `permission-query/${first.name}/${second.name}`,
      `${sysName}/${second.name}/${CAN_RESULT}`,
      diagMessage("loom.hosted-type-name-collision#permission-query", {
        ctxName: second.name,
        first: first.name,
        deployable: dep.name,
        platform: dep.platform,
        name: CAN_RESULT,
      }),
    );
  }
  for (const ctx of hosted)
    for (const wf of ctx.workflows) {
      if (!workflowEmitsCommandRoute(wf)) continue;
      for (const p of workflowRequestParams(wf, ctx)) {
        const name = recordName(p.type);
        const record = ctx.payloads.find((r) => r.name === name && r.systemLevel && !r.variants);
        if (!record) continue;
        report(
          `workflow-param/${record.name}`,
          `${sysName}/${ctx.name}/${record.name}`,
          diagMessage("loom.hosted-type-name-collision#workflow-param-record", {
            kind: record.kind,
            name: record.name,
            workflow: wf.name,
            ctxName: ctx.name,
            deployable: dep.name,
          }),
        );
      }
    }
  const first = new Map<string, { ctx: string; entry: string }>();
  for (const ctx of hosted)
    for (const { union, entry } of answeredResults(ctx)) {
      const owner = first.get(union);
      if (!owner) first.set(union, { ctx: ctx.name, entry });
      else if (owner.ctx !== ctx.name)
        report(
          `shared-result/${union}`,
          `${sysName}/${ctx.name}/${entry}`,
          diagMessage("loom.hosted-type-name-collision#shared-result", {
            entry,
            ctxName: ctx.name,
            firstEntry: owner.entry,
            first: owner.ctx,
            deployable: dep.name,
            platform: dep.platform,
          }),
        );
    }
}
