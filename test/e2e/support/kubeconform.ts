// `kubeconform` downloads one JSON schema per kind from GitHub.  A failed download
// says nothing about the manifests, so it is retried; an invalid manifest is not.
//
// `LOOM_KUBECONFORM_CACHE=<dir>` keeps the schemas between runs (k8s-build.yml
// restores the directory), and a retry fetches only what is still missing.

import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";

const ATTEMPTS = 4;
const DOWNLOAD_FAILED = /failed downloading schema/;

export interface Attempt {
  readonly status: number | null;
  readonly output: string;
}

/** Runs until a verdict about the manifests: success, or a failure that is not
 *  only about a download. */
export function untilVerdict(run: () => Attempt, attempts = ATTEMPTS, waitMs = 5_000): Attempt {
  for (let n = 1; ; n++) {
    const a = run();
    if (a.status === 0 || n >= attempts || !DOWNLOAD_FAILED.test(a.output)) return a;
    console.warn(`kubeconform: a schema download failed, attempt ${n} of ${attempts}`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs * n);
  }
}

/** Validate the manifests at `target` against the Kubernetes API schemas. */
export function kubeconform(target: string): void {
  const cache = process.env.LOOM_KUBECONFORM_CACHE;
  if (cache) mkdirSync(cache, { recursive: true });
  const args = ["-strict", "-summary", "-schema-location", "default"];
  if (cache) args.push("-cache", cache);
  const { status, output } = untilVerdict(() => {
    const r = spawnSync("kubeconform", [...args, target], { encoding: "utf8" });
    if (r.error) throw r.error;
    return { status: r.status, output: `${r.stdout}${r.stderr}` };
  });
  console.log(output);
  if (status !== 0) throw new Error(`kubeconform ${target} exited ${status}\n${output}`);
}
