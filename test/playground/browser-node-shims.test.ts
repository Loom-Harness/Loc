// The Node surface generated backend code uses that a browser worker lacks:
// `.unref()` on a timer, and `timingSafeEqual` from `node:crypto`.

import { webcrypto } from "node:crypto";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { CRYPTO_POLYFILL } from "../../web/src/engine/npm/esbuild-vfs-plugin.js";
import { postProcessNpmBundle } from "../../web/src/engine/npm/postprocess.js";

describe("browser shims for the generated backend", () => {
  it("answers `.unref()` on a numeric timer handle with the handle", () => {
    const code = `
      const timer = setInterval(() => {}, 1000);
      timer.unref();
      const chained = setTimeout(() => {}, 1000).unref().ref();
      clearTimeout(chained);
      out.push(timer, chained);
    `;
    const out: unknown[] = [];
    const cleared: unknown[] = [];
    // A worker's realm: numeric handles, no Node `process`.
    vm.runInNewContext(postProcessNpmBundle(code, { pglite: false }), {
      out,
      console,
      setTimeout: () => 7,
      setInterval: () => 3,
      clearTimeout: (h: unknown) => cleared.push(h),
    });
    expect(out).toEqual([3, 7]);
    expect(cleared).toEqual([7]);
  });

  it("compares with `timingSafeEqual`, refusing unequal lengths", () => {
    const mod = { exports: {} as { timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean } };
    vm.runInNewContext(CRYPTO_POLYFILL, {
      module: mod,
      crypto: webcrypto,
      Uint8Array,
      Uint32Array,
      DataView,
    });
    const { timingSafeEqual } = mod.exports;
    const bytes = (s: string) => new TextEncoder().encode(s);
    expect(timingSafeEqual(bytes("token"), bytes("token"))).toBe(true);
    expect(timingSafeEqual(bytes("token"), bytes("tokex"))).toBe(false);
    expect(() => timingSafeEqual(bytes("token"), bytes("tok"))).toThrow(/same byte length/);
  });
});
