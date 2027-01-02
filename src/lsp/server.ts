import type { Module } from "langium";
import {
  type DefaultSharedModuleContext,
  type LangiumSharedServices,
  type PartialLangiumSharedServices,
  startLanguageServer,
} from "langium/lsp";
import type { Connection } from "vscode-languageserver";
import { createDddServices } from "../language/ddd-module.js";
import { type DesignPacksFor, WholeModelChecks } from "./whole-model.js";

export interface ServerHost {
  /** Reads the custom design packs of a project in a folder, where there is a disk. */
  designPacks?: DesignPacksFor;
  /** Shared services that depend on where the documents live. */
  shared?: Module<LangiumSharedServices, PartialLangiumSharedServices>;
}

/** Langium drops the promise of the build an edit starts, and Node ends a process on a
 *  rejection nobody handles: a model the build throws on would take the editor's language
 *  services with it.  The edit that repairs the model builds again. */
function outliveFailedBuilds(shared: LangiumSharedServices): void {
  const lock = shared.workspace.WorkspaceLock;
  const write = lock.write.bind(lock);
  lock.write = (action) =>
    write(action).catch((err) => console.error("The documents could not be built.", err));
}

/** The language server of `src/language/`, with the whole-model checks beside it. */
export function startServer(
  connection: Connection,
  files: Omit<DefaultSharedModuleContext, "connection">,
  host: ServerHost = {},
): LangiumSharedServices {
  const checks = new WholeModelChecks(connection, host.designPacks);
  const { shared } = createDddServices({ connection: checks.connection, ...files }, host.shared);
  checks.watch(shared);
  outliveFailedBuilds(shared);
  startLanguageServer(shared);
  return shared;
}
