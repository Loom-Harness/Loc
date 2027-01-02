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

/** The language server of `src/language/`, with the whole-model checks beside it. */
export function startServer(
  connection: Connection,
  files: Omit<DefaultSharedModuleContext, "connection">,
  host: ServerHost = {},
): LangiumSharedServices {
  const checks = new WholeModelChecks(connection, host.designPacks);
  const { shared } = createDddServices({ connection: checks.connection, ...files }, host.shared);
  checks.watch(shared);
  startLanguageServer(shared);
  return shared;
}
