// A checked integer result calls `checkedInt` from `kernel/integers.ts`: the file
// that uses it imports it, the project carries the module, and it holds only the
// checks the project uses.  A project without integer arithmetic has no such file.
// Import hygiene, which no booted tier observes.
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

const source = (body: string) => `
system S {
  subdomain D {
    context C has handlers {
      aggregate Counter is optimisticallyConcurrent {
        count: int
        create(count: int) { }
        operation tick() { count := ${body} }
      }
    }
  }
  api A has routes(of: D)
  storage primary { type: postgres }
  resource st { for: C, kind: state, use: primary }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 4000 }
}`;

const text = (files: Map<string, string>, end: string) =>
  [...files].find(([p]) => p.endsWith(end))?.[1];

describe("ts aggregate — checked integer arithmetic imports its helper", () => {
  it("imports checkedInt and emits only that check", async () => {
    const files = await generateSystemFiles(source("count + 1"));
    const counter = text(files, "c/counter.ts") ?? "";
    expect(counter).toContain("checkedInt(this._count + 1)");
    expect(counter).toMatch(/import \{ checkedInt \} from "\.\.\/kernel\/integers(\.js)?"/);
    const kernel = text(files, "kernel/integers.ts") ?? "";
    expect(kernel).toContain("export function checkedInt(");
    expect(kernel).not.toContain("checkedLong");
  });

  it("emits no module without integer arithmetic", async () => {
    const files = await generateSystemFiles(source("0"));
    expect(text(files, "kernel/integers.ts")).toBeUndefined();
  });
});
