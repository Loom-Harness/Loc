// The readers of a text from the address (`src/lib/route-params.tsx`), run as the
// module the project gets: a value the server would refuse counts as none.
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { routeParamsModule } from "../../../src/generator/react/route-params.js";

type Reader = (raw: string | undefined) => unknown;

async function readers(): Promise<Record<string, Reader>> {
  const source = routeParamsModule(false)
    .replace(/^import .*$/gm, "")
    .replace(/export function RouteNotFound[\s\S]*$/, "");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  return import(`data:text/javascript,${encodeURIComponent(outputText)}`);
}

describe("the readers of a parameter of the address", () => {
  it("bring back what a link spells", async () => {
    const { intParam, decimalParam, dateParam, instantParam } = await readers();
    for (const n of [0, -7, 2 ** 31 - 1, -(2 ** 31)]) expect(intParam!(String(n))).toBe(n);
    for (const n of [0.5, -3, 1e-7, 1.5e-9, 1e21]) expect(decimalParam!(String(n))).toBe(n);
    expect(dateParam!("2024-02-29")).toBe("2024-02-29");
    for (const at of ["2026-01-31T23:30:00Z", "2026-01-31T23:30:00-05:00", "2026-01-31T23:30"])
      expect(instantParam!(at)).toBe(at);
  });

  it("take an amount with more digits than its type holds as none", async () => {
    const sized = (await readers()).sizedParam as (raw: string, p: number, s: number) => unknown;
    for (const text of ["999.99", "-0001.5000", "0", "0.10"]) expect(sized(text, 5, 2)).toBe(text);
    for (const text of ["1000", "1.234", "", "x", "1e2"]) expect(sized(text, 5, 2)).toBeUndefined();
  });

  it("take what the server refuses as none", async () => {
    const { intParam, decimalParam, dateParam, instantParam } = await readers();
    for (const text of ["2147483648", "-2147483649", "1.5", "", "x"])
      expect(intParam!(text), text).toBeUndefined();
    for (const text of ["9".repeat(400), "1e999", "Infinity", "1e", ""])
      expect(decimalParam!(text), text).toBeUndefined();
    for (const text of ["2026-02-30", "2025-02-29", "2026-13-01", "2026-04-31"]) {
      expect(dateParam!(text), text).toBeUndefined();
      expect(instantParam!(`${text}T00:00:00Z`), text).toBeUndefined();
    }
  });
});
