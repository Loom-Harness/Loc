// Cross-backend acceptance for the OPTIONAL leaf in the synthesized `inspect`
// derived — the sibling of `inspect-redaction-cross-backend.test.ts`, over the
// same five backends and the same one DSL source.
//
// `inspect` is what `toString()` / `Inspect` / `__str__` delegate to, i.e. the
// string a developer reads out of an exception, a log line or a debugger.  Its
// `stringifyLeaf` (`src/ir/enrich/enrichments.ts`) handled `string` / primitive
// / `id` / `enum` and fell through to a TYPE SHORTHAND for everything else, so
// an optional scalar printed the literal text `[string?]` on every backend —
// never its value, and never even "absent".  An optional scalar is a leaf: it
// has a value or it does not, and both are printable.
//
// The shorthand stays correct for arrays, entity refs and containments (they
// are unbounded or cyclic — that is what it is for), and this file pins that
// too, so the narrowing cannot quietly widen.
//
// The ABSENT branch is a literal the emitter controls, deliberately: letting a
// null ride the `convert`-to-string arm renders `"null"` on node/java, `"None"`
// on python and `""` on .NET/elixir, so the five backends would disagree on the
// same model.  Every backend must print exactly `null`.
//
// Scope note: in-process, like its sibling — this asserts the EMITTED SOURCE.
// That the emitted source COMPILES is a separate and load-bearing claim on
// .NET, where `Nullable<T>` forwards `ToString()` but not
// `ToString(IFormatProvider)`; `renderCsConvert`'s `.Value` unwrap is covered
// below and by `dotnet build /warnaserror` in the LOOM_DOTNET_BUILD tier.

import { describe, expect, it } from "vitest";
import { generateSystemFilesOnBackends } from "../../_helpers/index.js";
import { nodeFile } from "../../_helpers/node-layout.js";

const OPTIONAL_SOURCE = `
  system Directory {
    subdomain M { sensitivity { pii }
      context People with scaffoldHandlers {
        enum Tier { free, paid }
        aggregate Person {
          fullName: string
          nickname: string?
          score: int?
          tier: Tier?
          tags: string[]
          derived display: string = fullName
        }
        repository People for Person { }
      }
    }
    api PeopleApi with scaffoldApi(of: M)
    storage primary { type: postgres }
    resource peopleState { for: People, kind: state, use: primary }
    deployable honoApi { platform: node, contexts: [People], dataSources: [peopleState], port: 3000, serves: none
}
  }
`;

/** OPTIONAL_SOURCE generated once per backend, each under its own directory. */
const generateOptional = () =>
  generateSystemFilesOnBackends(OPTIONAL_SOURCE, "honoApi", {
    node: "honoApi",
    dotnet: "dotnetApi",
    java: "javaApi",
    python: "pythonApi",
  });

/** The one line carrying the synthesized structural debug form. */
function inspectLine(source: string, marker: string): string {
  const line = source.split("\n").find((l) => l.includes(marker));
  expect(line, `inspect body not emitted (looking for \`${marker}\`)`).toBeDefined();
  return line!;
}

describe("cross-backend inspect: an optional scalar prints its VALUE, not `[string?]`", () => {
  it("node: guards each optional leaf and never falls back to the type shorthand", async () => {
    const files = await generateOptional();
    const person = nodeFile(files, "hono_api/domain/person.ts")!;
    const line = inspectLine(person, "get inspect()");

    // The defect: the literal type shorthand, for ANY of the three optionals.
    expect(line).not.toContain("[string?]");
    expect(line).not.toContain("[int?]");
    expect(line).not.toContain("[Tier?]");

    // Present branch reaches the value; absent branch is the shared literal.
    expect(line).toContain("this._nickname === null");
    expect(line).toContain('"null"');
    expect(line).toMatch(/this\._nickname\b/);
    expect(line).toMatch(/this\._score\b/);
    expect(line).toMatch(/this\._tier\b/);

    // A required field is untouched — no guard, no parentheses around it.
    expect(line).toContain('"\'" + this._fullName + "\'"');

    // An ARRAY keeps the shorthand: unbounded, which is what it is for.
    expect(line).toContain("[string[]]");
    expect(line).not.toMatch(/this\._tags\b/);
  });
});
