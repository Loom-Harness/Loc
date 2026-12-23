// Preload (`node --import`) that makes the built node emitters offer no enum
// schema, so a routes file names one nothing declares.
import { registerHooks } from "node:module";

registerHooks({
  load(url, context, next) {
    const loaded = next(url, context);
    if (!url.endsWith("/hono/shared/routes-builder.js")) return loaded;
    const source = String(loaded.source);
    const seeded = source.replace(/(const usedEnums = )collectUsedEnums\(/, "$1((..._) => [])(");
    if (seeded === source) throw new Error("seed-undeclared-schema: the emitter moved");
    return { ...loaded, source: seeded };
  },
});
