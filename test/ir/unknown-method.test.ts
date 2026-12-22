import { describe, expect, it } from "vitest";
import { validate } from "../../src/api/index.js";

// `loom.unknown-method` — a method call on a named shape that declares no such
// method.  A handler's `n.op(…)` and a domain service's `n.op()` statements are
// the two places the language layer types no member, so without the IR check
// the invented name reaches the generated code as a call that does not exist.

const wrap = (body: string): string => `
system Notes {
  subdomain P {
    context T has handlers {
      aggregate Note {
        title: string
        operation rename(t: string) { title := t }
      }
${body}
    }
  }
  api A has routes(of: P)
  storage primary { type: postgres }
  resource st { for: T, kind: state, use: primary }
  deployable api { platform: node contexts: [T] dataSources: [st] serves: A port: 4000 }
}
`;

async function errors(src: string): Promise<{ code?: string; message: string }[]> {
  const r = await validate(src);
  return r.diagnostics.filter((d) => d.severity === "error");
}

const handler = (stmt: string): string =>
  wrap(`      command Touch { id: Note id }
      commandHandler Touch(cmd: Touch) { let n = Note.get(cmd.id)  ${stmt} }`);

describe("loom.unknown-method", () => {
  it("refuses an invented operation called from a commandHandler", async () => {
    const errs = await errors(handler(`n.frobnicate()`));
    expect(errs.map((e) => e.code)).toEqual(["loom.unknown-method"]);
    expect(errs[0]?.message).toContain("'Note' has no method 'frobnicate'");
    expect(errs[0]?.message).toContain("rename");
  });

  it("refuses an invented method called from a domain service", async () => {
    const errs = await errors(wrap(`      domainService S { operation f(n: Note) { n.zuk() } }`));
    expect(errs.map((e) => e.code)).toEqual(["loom.unknown-method"]);
    expect(errs[0]?.message).toContain("'zuk'");
  });

  it("accepts a declared operation from the same places", async () => {
    expect(await errors(handler(`n.rename("x")`))).toEqual([]);
    expect(
      await errors(wrap(`      domainService S { operation f(n: Note) { n.rename("x") } }`)),
    ).toEqual([]);
  });
});
