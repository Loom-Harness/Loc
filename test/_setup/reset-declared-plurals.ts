// The declared-plural dictionary is process-wide, and the `unit` and `corpus`
// projects share one module graph per worker (`isolate: false`): whatever a
// file's models declare stays installed for the next file in that worker.  A
// setup file runs before each test file, so every file starts from the built-in
// plurals alone, whichever file ran before it.

import { setDeclaredPlurals } from "../../src/util/naming.js";

setDeclaredPlurals(new Map());
