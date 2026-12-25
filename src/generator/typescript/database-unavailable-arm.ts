// The first arm of every `app.onError`: a request that got no database
// connection answers 503 where nothing of it can have happened
// (`src/ir/plan/database-unavailable.ts`); `platform/obs/database.ts` decides.
// First, because an error that wraps the lost connection would match another arm.

import { T } from "./ts-symbols.js";

export const databaseUnavailableArmLines = (): string[] => [
  `    const unavailable = ${T.databaseUnavailable}(err, c);`,
  "    if (unavailable) return unavailable;",
];
