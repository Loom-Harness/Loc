// Whether a system's tests move time (`advance <duration>` in a `test e2e`
// body).  When they do, the generated runtime carries the test clock: the one
// clock of the process, moved through a hook that exists only under the test
// reset.  A system whose tests never move time carries none of it.

import type { SystemIR, TestE2EIR, TestStmtIR } from "../types/loom-ir.js";

export const advancesTime = (statements: readonly TestStmtIR[]): boolean =>
  statements.some((s) => s.kind === "advance");

export const movingTests = (sys: SystemIR): TestE2EIR[] =>
  sys.e2eTests.filter((t) => advancesTime(t.statements));

export const usesTestClock = (sys: SystemIR): boolean => movingTests(sys).length > 0;
