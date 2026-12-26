// Assembler of the hand-written handlers' contract and implementation files.

import { refType, tsImportSlot, tsNamed } from "../../../../generator/_imports/ts.js";
import {
  barrel,
  contextFiles,
  contextModules,
  NODE_MODULES,
} from "../../../../generator/typescript/layout.js";
import { T } from "../../../../generator/typescript/ts-symbols.js";
import { type HatchHost, handlerHatch } from "../../../../ir/plan/handler-hatch.js";
import type { EnrichedBoundedContextIR, QueryHandlerIR } from "../../../../ir/types/loom-ir.js";
import { hatchStub } from "../../../../util/hatch.js";
import { hatchResultTs } from "../hatch-result.js";
import {
  hatchCtxName,
  hatchRequestName,
  hatchResultName,
  modelTypeModules,
  recordDecls,
  renderHatchContract,
  spellModelTypes,
} from "../hatch-wrapper.js";
import { externImplFilePath, externImplFn, type Handler, handlerKebab } from "./shared.js";

/** The generated types of one hand-written handler body
 *  (`<context>/<kebab>-handler-contract.ts`): its `ctx`, request and result.
 *  Regenerated on every build, so a model change reaches the user's body as
 *  these types. */
function renderExternHandlerContract(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  hatchHost: HatchHost | undefined,
): string {
  const contract = renderHatchContract(h, handlerHatch(h, ctx, hatchHost)!, ctx);
  const spell = (text: string): string => spellModelTypes(text, modelTypeModules(ctx));
  return `// Auto-generated.  Do not edit by hand.
// The types of the hand-written body of \`${ctx.name}.${h.name}\`
// (\`${handlerKebab(h.name)}-handler-impl.ts\`).
${tsImportSlot(barrel("ids"))}

${contract.decl}

export type ${hatchRequestName(h)} = ${spell(contract.requestType)};

export type ${hatchResultName(h)} = ${spell(h.returnType ? hatchResultTs(h.returnType, ctx) : "void")};
`;
}

/** `<context>/record-types.ts`: the records the context's handler contracts
 *  name, and the records those name.  Undefined when they name none. */
function renderRecordTypes(
  ctx: EnrichedBoundedContextIR,
  contracts: readonly string[],
): string | undefined {
  const decls = recordDecls(ctx);
  const modules = modelTypeModules(ctx);
  const own = contextModules(ctx.name).recordTypes;
  const named = new Set<string>();
  const visit = (text: string): void => {
    for (const [name, decl] of decls) {
      if (named.has(name) || !text.includes(refType(tsNamed(own, name)))) continue;
      named.add(name);
      visit(spellModelTypes(decl.slice(decl.indexOf(name) + name.length), modules));
    }
  };
  for (const c of contracts) visit(c);
  if (named.size === 0) return undefined;
  const body = [...decls]
    .filter(([name]) => named.has(name))
    .map(([name, decl]) => {
      const at = decl.indexOf(name) + name.length;
      return decl.slice(0, at) + spellModelTypes(decl.slice(at), modules);
    });
  return `// Auto-generated.  Do not edit by hand.
// The plain object shapes of the records this context's hand-written handler
// bodies take and answer: a record has no domain class on this backend.
${tsImportSlot(barrel("ids"))}

${body.join("\n")}
`;
}

/** Render one extern handler's scaffold-once impl module.  The generated route
 *  (or its `dispatch<Record>` entry) imports `<camelName>Impl` and calls it as
 *  `(request, ctx)` inside the wrapper `handlerHatch` describes; this file is
 *  the user's — Loom writes it once (the `loom:scaffold-once` marker on line 1
 *  tells the CLI writer to PRESERVE it on regen), and the default body throws
 *  loudly so a forgotten implementation answers 501 (the message naming the
 *  file goes to the log), not a silent no-op.  Its types are the generated
 *  contract module's. */
function renderExternHandlerImpl(h: Handler, ctx: EnrichedBoundedContextIR): string {
  const kind = (ctx.queryHandlers ?? []).includes(h as QueryHandlerIR)
    ? "queryHandler"
    : "commandHandler";
  const throwMsg = `extern ${kind} '${h.name}' is not implemented — fill in ${externImplFilePath(ctx.name, h.name)}`;
  const contract = contextModules(ctx.name).handlerContract(handlerKebab(h.name));
  const acting =
    kind === "commandHandler"
      ? `
// A row changes through the functions of its \`<aggregate>.gates.ts\`, which take
// \`ctx.work\`; \`ctx.repositories\` store what they return.`
      : "";
  const type = (name: string): string => refType(tsNamed(contract, name));
  return `// This file is yours: it is written only when it is missing, and
// regeneration never overwrites it, so your implementation survives.
// Replace the \`throw\` with the extern handler's real logic
// (the one external-service call this handler wraps).  \`ctx\` is what the
// generated wrapper gives it.  Its types, and the request's and result's, are
// generated from the model in ./${handlerKebab(h.name)}-handler-contract.ts.
// Return domain values: the generated route serializes them and applies the masks.${acting}
${tsImportSlot(NODE_MODULES.errors)}
${tsImportSlot(contract, { order: [hatchCtxName(h), hatchRequestName(h), hatchResultName(h)] })}

export async function ${externImplFn(h.name)}(request: ${type(hatchRequestName(h))}, ctx: ${type(hatchCtxName(h))}): Promise<${type(hatchResultName(h))}> {
  throw new ${T.NotImplementedError}(${JSON.stringify(throwMsg)});
}
`;
}

/** Emit, for every extern `commandHandler` / `queryHandler` in a context, the
 *  generated contract module and the scaffold-once impl module
 *  (`<context>/<kebab>-handler-impl.ts`), plus the record types the contracts
 *  name.  A no-op for a context with no extern handler. */
export function emitExternHandlerImpls(
  ctx: EnrichedBoundedContextIR,
  out: Map<string, string>,
  hatchHost: HatchHost | undefined = undefined,
): void {
  const contracts: string[] = [];
  for (const h of [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])]) {
    if (!h.extern) continue;
    const contract = renderExternHandlerContract(h, ctx, hatchHost);
    contracts.push(contract);
    out.set(contextFiles(ctx.name).handlerContract(handlerKebab(h.name)), contract);
    out.set(
      externImplFilePath(ctx.name, h.name),
      hatchStub(renderExternHandlerImpl(h, ctx), `${ctx.name}.${h.name}`),
    );
  }
  const records = renderRecordTypes(ctx, contracts);
  if (records !== undefined) out.set(contextFiles(ctx.name).recordTypes, records);
}
