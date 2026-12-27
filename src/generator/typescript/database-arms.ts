// The first arms of every `app.onError`: what the database did to the request,
// whatever the model says.
//
//   - It got no connection: 503 where nothing of it can have happened
//     (`src/ir/plan/database-unavailable.ts`; `platform/obs/database.ts` decides).
//   - Its transaction was refused because another one was changing the same rows: 409
//     (`src/ir/plan/refused-commit.ts`; `platform/refused-commit.ts` decides).
//
// First, because an error that wraps one of them would match another arm.

import { T } from "./ts-symbols.js";

export const databaseArmLines = (): string[] => [
  `    const refused = ${T.databaseUnavailable}(err, c) ?? ${T.refusedCommit}(err, c);`,
  "    if (refused) return refused;",
];
