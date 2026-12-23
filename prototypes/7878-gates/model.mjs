// Loads a .ddd and generates it, over the compiled toolchain in out/.
import { NodeFileSystem } from "langium/node";
import { URI } from "vscode-uri";
import { enrichLoomModel } from "../../out/ir/enrich/enrichments.js";
import { lowerModel } from "../../out/ir/lower/lower.js";
import { createDddServices } from "../../out/language/ddd-module.js";
import { generateSystems, withHatchStubs } from "../../out/system/index.js";

export async function load(file) {
  const services = createDddServices(NodeFileSystem).Ddd;
  const doc = await services.shared.workspace.LangiumDocuments.getOrCreateDocument(URI.file(file));
  await services.shared.workspace.DocumentBuilder.build([doc], { validation: true });
  const errors = (doc.diagnostics ?? []).filter((d) => d.severity === 1);
  if (errors.length) throw new Error(errors.map((e) => e.message).join("\n"));
  return doc.parseResult.value;
}
export const enriched = (ast) => enrichLoomModel(lowerModel(ast));
export const generate = (ast) => withHatchStubs(generateSystems(ast));
export const contextsOf = (loom) => [
  ...(loom.contexts ?? []),
  ...loom.systems.flatMap((s) => s.subdomains.flatMap((d) => d.contexts)),
];
