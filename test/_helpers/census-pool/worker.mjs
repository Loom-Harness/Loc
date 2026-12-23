// The worker half of `pool.ts`.  Plain JavaScript: it installs the TypeScript
// loader before anything TypeScript is imported.
import { register } from "node:module";
import { parentPort, workerData } from "node:worker_threads";

register(new URL("./ts-loader.mjs", import.meta.url));

const run = (await import(workerData.module))[workerData.name];

parentPort.on("message", async ({ index, input }) => {
  try {
    parentPort.postMessage({ index, output: await run(input) });
  } catch (e) {
    parentPort.postMessage({ index, error: String(e?.stack ?? e) });
  }
});
parentPort.postMessage({ ready: true });
