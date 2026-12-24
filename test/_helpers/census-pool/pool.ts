// One census, several cores.  A whole-corpus census is a list of independent
// cases (generate a source, read its tree), and a test file runs on one core.
// `mapInWorkers` runs the cases on worker threads and returns their results in
// case order, so what the test merges and asserts does not depend on which
// worker finished first.  A case that throws, or a worker that dies, rejects.

import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";

/** Each worker holds its own copy of the toolchain, about 1 GB.  Two keep a
 *  census near the memory it takes on one thread; more run out of memory on a
 *  16 GB machine when the censuses run together with the rest of the suite. */
const MAX_WORKERS = 2;

type Reply =
  | { readonly ready: true }
  | { readonly index: number; readonly output: unknown }
  | { readonly index: number; readonly error: string };

/** `inputs.map(fn)`, where `fn` is the export `name` of the TypeScript module
 *  at `module`.  Inputs and outputs cross threads, so both are plain data. */
export async function mapInWorkers<I, O>(
  module: URL,
  name: string,
  inputs: readonly I[],
): Promise<O[]> {
  const out = new Array<O>(inputs.length);
  const size = Math.min(availableParallelism(), MAX_WORKERS, inputs.length);
  const workers: Worker[] = [];
  let next = 0;
  let done = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      if (inputs.length === 0) return resolve();
      for (let i = 0; i < size; i++) {
        const w = new Worker(new URL("./worker.mjs", import.meta.url), {
          workerData: { module: module.href, name },
          // A case allocates a whole AST, IR and tree and drops them: a larger
          // young generation spends less of the run collecting.
          resourceLimits: { maxYoungGenerationSizeMb: 64 },
        });
        workers.push(w);
        w.on("message", (reply: Reply) => {
          if ("error" in reply) {
            return reject(new Error(`census case ${reply.index} failed:\n${reply.error}`));
          }
          if ("index" in reply) {
            out[reply.index] = reply.output as O;
            if (++done === inputs.length) return resolve();
          }
          if (next < inputs.length) {
            const index = next++;
            w.postMessage({ index, input: inputs[index] });
          }
        });
        w.on("error", reject);
        w.on("exit", (code) => reject(new Error(`census worker exited early (code ${code})`)));
      }
    });
  } finally {
    await Promise.all(workers.map((w) => w.terminate()));
  }
  return out;
}
