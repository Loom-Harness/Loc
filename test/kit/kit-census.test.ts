// Every kit source is copied into a generated project by exactly the emitter
// that names it, and the project file is the kit file byte for byte.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { Metrics } from "../../src/generator/_obs/metrics.js";
import { HttpSpanAttr, SpanAttr } from "../../src/generator/_obs/tracing.js";
import { emitObservabilityFiles } from "../../src/platform/hono/shared/observability-builder.js";

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

describe("runtime kit census", () => {
  const root = join(__dirname, "../../kit/node");
  const files = walk(root)
    .map((p) => relative(root, p))
    .filter((f) => f !== "tsconfig.json");

  it("has kit files", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it("every kit file is named by an emitter and ships verbatim", () => {
    const out = new Map<string, string>();
    emitObservabilityFiles(out, "svc");
    for (const f of files) {
      if (f === "platform/obs/service.ts") continue;
      // The scheduler kit ships with a deployable that owns timers; its
      // verbatim-copy check is in test/platform/hono-timer-scheduler.test.ts.
      if (f.startsWith("platform/scheduler/")) continue;
      // The outbox kit ships with a deployable that has a durable channel; its
      // verbatim-copy check is in test/generator/typescript/outbox-emission.test.ts.
      if (f.startsWith("platform/outbox/")) continue;
      // The test clock ships with a model whose tests move time; its
      // verbatim-copy check is in test/ir/test-clock.test.ts.
      if (f === "platform/test-clock.ts") continue;
      // Likewise the send-fault switch (test/ir/test-delivery.test.ts).
      if (f === "platform/test-faults.ts") continue;
      // No emitter ships the answer door: the test below holds that, and fails
      // when one starts to, so this line goes with the first consumer.
      if (f === "platform/wire.ts") continue;
      expect(out.get(f), `${f} is not emitted by any kit consumer`).toBe(
        readFileSync(join(root, f), "utf8"),
      );
    }
  });

  it("no emitter names the answer door", () => {
    const src = join(__dirname, "../../src");
    const naming = walk(src).filter(
      (p) => p.endsWith(".ts") && /platform\/wire["`.]/.test(readFileSync(p, "utf8")),
    );
    expect(naming.map((p) => relative(src, p))).toEqual([]);
  });

  it("the kit's metrics and span attributes spell what the neutral catalogs pin", () => {
    const metrics = readFileSync(join(root, "platform/obs/metrics.ts"), "utf8");
    for (const m of Object.values(Metrics)) {
      expect(metrics, m.name).toContain(JSON.stringify(m.name));
      expect(metrics, `${m.name} help`).toContain(JSON.stringify(m.help));
      for (const l of m.labels)
        expect(metrics, `${m.name} label ${l}`).toContain(JSON.stringify(l));
    }
    const requestId = readFileSync(join(root, "platform/obs/request-id.ts"), "utf8");
    for (const v of [...Object.values(SpanAttr), ...Object.values(HttpSpanAttr)]) {
      expect(requestId, v).toContain(JSON.stringify(v));
    }
  });
});
