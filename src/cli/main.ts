import { installFsBackendSource } from "../platform/fs-discovery.js";
import { isInputError } from "./input-error.js";
import { buildProgram } from "./program.js";
import { InvalidModelError } from "./project.js";

const program = buildProgram();

// Install the fs-backed `discoverBackends()` source before any
// platform resolution.  Composes the in-tree default with whatever
// `@loom/*` backend packages are installed in the project's
// `node_modules`.  Today this is a no-op for emitted output because
// the fs source returns the same surface instances as the in-tree
// default; once the workspace package becomes the true source of
// code, this call becomes load-bearing.  Errors during fs walk
// (missing `node_modules`, permission, malformed manifest) are
// non-fatal — the function returns whatever it could read, and the
// composition falls back to the in-tree set.
await installFsBackendSource(process.cwd()).catch((err) => {
  // Don't take down the CLI for a discovery hiccup; just leave the
  // in-tree default active.
  console.warn(
    `loom: fs backend discovery skipped (${
      err instanceof Error ? err.message : String(err)
    }); using in-tree default.`,
  );
});

program.parseAsync(process.argv).catch((err) => {
  // A fault of the CLI keeps its stack; a mistake of the caller's does not.
  if (err instanceof InvalidModelError) console.error(err.message);
  else console.error(isInputError(err) ? `ddd: ${err.message}` : err);
  process.exit(1);
});
