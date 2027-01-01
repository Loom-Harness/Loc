// Renders `docs/promises.md` from the promise register
// (`src/ir/plan/promises.ts`).  The same pure function backs the writer
// (`scripts/gen-promises-docs.mjs`) and the drift test.

import { isProved, PROMISES } from "../ir/plan/promises.js";

export function renderPromisesMarkdown(): string {
  const rows = PROMISES.map((p) => {
    const proof = isProved(p)
      ? p.ruleKinds.length > 0
        ? p.ruleKinds.map((k) => `\`${k}\``).join(", ")
        : "the foreign-row probe"
      : `**UNPROVED** — ${p.fence!.deferred} (fence until ${p.fence!.reviewUntil})`;
    const again = p.secondProof ? `. Again: ${p.secondProof}` : "";
    return `| ${p.id} | ${p.name} | ${p.statement} | ${proof}${again} |`;
  });
  return [
    "<!-- Generated from src/ir/plan/promises.ts by `npm run docs:promises`. Do not edit. -->",
    "",
    "# Promises",
    "",
    "The guarantees generated code makes to an author. Each is proved by the probes of one or more rule kinds in `ddd conform`; a failing probe is reported as the promise it breaks (`FAIL P-2 Gates hold`). `ddd verify` lists each promise a model uses as a built-in requirement ([verify.md](verify.md#promises)).",
    "",
    "An **unproved** promise has no probe yet. It is listed with an expiring fence, and it never fails a verdict.",
    "",
    "| Id | Name | Promise | Proved by |",
    "|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
}
