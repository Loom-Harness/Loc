// The `ddd` command tree, built without running it (`main.ts` runs it).

import { Command } from "commander";
import { LOOM_VERSION } from "../api/index.js";
import { registerBreakpointsCommand } from "./commands/breakpoints.js";
import { registerDiffCommand } from "./commands/diff.js";
import { registerEmitFrontendContractCommand } from "./commands/emit-frontend-contract.js";
import {
  registerGenerateCommand,
  registerRenderCommand,
  registerScaffoldCommand,
} from "./commands/generate.js";
import { registerI18nCommand } from "./commands/i18n.js";
import { registerMigrateCommand } from "./commands/migrate.js";
import { registerNewCommand } from "./commands/new.js";
import { registerParseCommand } from "./commands/parse.js";
import { registerPatchCommand } from "./commands/patch.js";
import { registerSnapshotCommand } from "./commands/snapshot.js";
import { registerTestCommand } from "./commands/test.js";
import { registerTraceCommand } from "./commands/trace.js";
import { registerUnfoldCommand } from "./commands/unfold.js";
import { registerVerifyCommand } from "./commands/verify.js";
import { registerConformCommand } from "./conform/index.js";

export function buildProgram(): Command {
  const program = new Command();

  program.name("ddd").description("DDD DSL CLI").version(LOOM_VERSION);

  registerParseCommand(program);
  registerPatchCommand(program);
  registerGenerateCommand(program);
  registerScaffoldCommand(program);
  registerRenderCommand(program);
  registerMigrateCommand(program);
  registerDiffCommand(program);
  registerTestCommand(program);
  registerVerifyCommand(program);
  registerConformCommand(program);
  registerTraceCommand(program);
  registerBreakpointsCommand(program);
  registerUnfoldCommand(program);
  registerSnapshotCommand(program);
  registerNewCommand(program);
  registerI18nCommand(program);
  registerEmitFrontendContractCommand(program);
  return program;
}
