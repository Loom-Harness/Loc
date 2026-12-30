// What a validation refusal may echo of the request it refused
// (`kit/node/kernel/problem-params`).

import { Decimal } from "decimal.js";
import { describe, expect, it } from "vitest";
import { echoedParams } from "~/kernel/problem-params";

describe("echoedParams", () => {
  it("passes plain wire values through unchanged, in order", () => {
    const sent = {
      name: "ada",
      qty: 3,
      on: false,
      none: null,
      tags: ["a", "b"],
      price: { amount: "12.50", currency: "EUR", lines: [{ n: 1 }] },
    };
    expect(JSON.stringify(echoedParams(sent))).toBe(JSON.stringify(sent));
  });

  it("leaves out every member that is not a plain wire value", () => {
    class Secret {
      readonly token = "s3cr3t";
    }
    const echoed = echoedParams({
      kept: 1,
      at: new Date(0),
      amount: new Decimal("1.5"),
      held: new Secret(),
      call: () => 1,
      nan: Number.NaN,
      absent: undefined,
      list: [1, new Date(0)],
      inner: { kept: "y", at: new Date(0) },
    });
    expect(echoed).toStrictEqual({ kept: 1, inner: { kept: "y" } });
    expect(echoedParams("a string")).toStrictEqual({});
    expect(echoedParams(new Secret())).toStrictEqual({});
  });

  it("echoes a file without the address the client wrote for it", () => {
    const { url, ...file } = {
      url: "https://elsewhere.example",
      key: "k",
      contentType: "a/b",
      size: 1,
    };
    const sent = { cover: { url, ...file, name: "n" }, scan: { files: [{ url, ...file }] }, url };
    expect(echoedParams(sent)).toStrictEqual({
      cover: { ...file, name: "n" },
      scan: { files: [file] },
      url,
    });
    expect(echoedParams({ link: { url, key: "k" } })).toStrictEqual({ link: { url, key: "k" } });
  });

  it("echoes a 64-bit integer as its digits, within the same room", () => {
    expect(echoedParams({ views: 9007199254740993n, marks: [1n, -2n] })).toStrictEqual({
      views: "9007199254740993",
      marks: ["1", "-2"],
    });
    expect(echoedParams({ views: 10n ** 5000n })).toStrictEqual({});
  });

  it("does not reflect an oversized or deeply nested value back whole", () => {
    const echoed = echoedParams({
      long: "x".repeat(5000),
      many: Array.from({ length: 5000 }, () => 0),
      deep: { a: { b: { c: { d: 1 } } } },
    });
    expect(echoed).toStrictEqual({ deep: { a: { b: {} } } });
    const filled = echoedParams(
      Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`k${i}`, "x".repeat(100)])),
    );
    expect(JSON.stringify(filled).length).toBeLessThan(4096 + 1024);
    expect(Object.keys(filled).length).toBeGreaterThan(30);
  });

  it("keeps a member named __proto__ as a member", () => {
    const echoed = echoedParams(JSON.parse('{"__proto__": {"x": 1}}'));
    expect(Object.keys(echoed)).toEqual(["__proto__"]);
    expect(Object.getPrototypeOf(echoed)).toBe(Object.prototype);
  });
});
