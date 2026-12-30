// The schema a live backend's chain derives for a module, for a test that asks
// for it without the chain (`buildMigrations` opens this naming from the
// deployable that owns the chain).

import { withColumnNaming } from "../../src/ir/util/column-name.js";
import { schemaFromModule as derive } from "../../src/system/migrations-builder.js";

export const schemaFromModule = (...args: Parameters<typeof derive>): ReturnType<typeof derive> =>
  withColumnNaming("reference-id", () => derive(...args));
