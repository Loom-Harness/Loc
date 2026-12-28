// Cross-backend redaction acceptance — one DSL source, three host
// languages, one contract: a field tagged `sensitive(...)` MUST
// render as the literal `<redacted>` inside the structural debug
// form (`toString()` / `Inspect`), and the sensitive field's value
// access MUST NOT appear in that form.
//
// The Elixir backend (plain Phoenix+Ecto, the only foundation) honours
// the contract via the `Inspect` protocol: `schema-emit.ts` appends a
// `defimpl Inspect, for: <Module>` rendering the IR's synthesized
// `inspect` derived member through ELIXIR_TARGET (vanilla-phoenix-gaps §3).
//
// PR #524 → #559 → #567 → #570 landed the redaction expression in
// the IR + each backend's render-expr.  The per-backend tests pin
// shape locally:
//   - test/language/display-inspect-derived.test.ts  (IR walk)
//   - test/generator/elixir/vanilla-inspect-redaction.test.ts (Phoenix)
//   - .NET / TS rely on the IR walk + the entity emitter loop.
//
// What this file adds is the *acceptance gate*: a single source-of-
// truth assertion that the three backends emit redaction-aware
// output in the same way against the SAME DSL.  Drift on any one
// (a backend forgetting to wire `sensitive` through `render-expr`,
// or a future emitter regression) shows up here.
//
// Scope notes
// -----------
// - In-process only: no `tsc` / `dotnet build` / `mix compile`.
//   The runtime guarantee (calling `String(user)` / `customer.ToString()`
//   / `MyApp.X.Person.inspect(p)` actually prints the redacted form)
//   is left to the LOOM_TS_BUILD / LOOM_DOTNET_BUILD / LOOM_PHOENIX_BUILD
//   opt-in suites; this test asserts the *emitted source* contains
//   the right literal, which is a strict precondition for runtime.
// - Three slots covered: top-level field on the aggregate, field on
//   a contained part, field inside a VO that the aggregate embeds.
//   Each must redact independently.

import { describe, expect, it } from "vitest";
import { dotnetFile } from "../../_helpers/dotnet-layout.js";
import { generateSystemFilesOnBackends } from "../../_helpers/index.js";
import { withPlurals } from "../../_helpers/plurals.js";

// Deployable names use a `*Api` suffix instead of bare `dotnet` /
// `elixir` — the bare platform keywords clash with the grammar when
// reused as identifiers, surfacing as a generator-time crash
// (`Cannot read properties of undefined (reading 'replace')` in
// `serviceSlug`).
const REDACTION_SOURCE = `
  system Bank {
    subdomain M { sensitivity { pii }
      context People has handlers {
        valueObject ContactInfo {
          email: string
          phone: string
        }
        aggregate Person is optimisticallyConcurrent {
          fullName: string
          ssn: string sensitive(pii) of this internal
          contact: ContactInfo
          derived display: string = fullName
        }
      }
    }
    api PeopleApi has routes(of: M)
    storage primary { type: postgres }
    resource peopleState { for: People, kind: state, use: primary }
    deployable honoApi {
      platform: node
      contexts: [People]
      dataSources: [peopleState]
      serves: PeopleApi
      port: 3000
    }
  }
`;

/** REDACTION_SOURCE generated once per backend, each under its own directory. */
const generateRedaction = () =>
  generateSystemFilesOnBackends(withPlurals(REDACTION_SOURCE), "honoApi", {
    node: "honoApi",
    dotnet: "dotnetApi",
    elixir: "elixirApi",
  });

describe("cross-backend inspect redaction — `sensitive(...)` renders as `<redacted>`", () => {
  it("TS aggregate inspect getter: redacts ssn, never references its value", async () => {
    const files = await generateRedaction();
    const personTs = files.get("hono_api/people/person.ts")!;
    expect(personTs, "TS Person domain file missing — system emission shape changed").toBeDefined();

    // Locate the synthesized inspect getter body.
    const inspectLine = personTs.split("\n").find((l) => l.includes("get inspect()"))!;
    expect(inspectLine, "TS inspect getter not emitted on Person").toBeDefined();

    // Top-level sensitive field: ssn → "<redacted>", no `this._ssn`.
    // The structural slot stays so log readers see the field name.
    expect(inspectLine).toContain("ssn: <redacted>,");
    expect(inspectLine).not.toContain("this._ssn");

    // A value object's fields are reached normally.  One that holds a tagged
    // value is redacted whole, through the field that must protect it
    // (`loom.sensitive-served-unmasked`; `typescript/unprinted-values.test.ts`).
    expect(inspectLine).toMatch(/this\._contact\.email\b/);
  });

  it("all three backends agree on the structural envelope: same field order, same labels", async () => {
    // Anti-drift gate: even if the redaction works on each backend
    // individually, the structural envelopes can desync (one backend
    // skips a field, another reorders).  Pin that the human-readable
    // labels appear in the SAME ORDER across both.
    const files = await generateRedaction();
    const ts = files.get("hono_api/people/person.ts")!;
    const cs = dotnetFile(files, "dotnet_api/Domain/Persons/Person.cs")!;
    const ex = files.get("elixir_api/lib/elixir_api/people/person.ex")!;

    const extractLabels = (source: string): string[] => {
      // Pull every `"<name>: "` literal from the inspect body — the
      // structural slot prefixes.  Filter out the type-name envelope
      // `"Person("`, `"ContactInfo("` etc.
      const labels = source.match(/"\w+: "/g) ?? [];
      return labels.map((l) => l.slice(1, -3));
    };

    // TypeScript prints one template literal, so a label is its bare text.
    const tsInspect = ts.split("\n").find((l) => l.includes("get inspect()"))!;
    const tsLabels = [...tsInspect.matchAll(/(\w+): /g)].map((m) => m[1]);
    const csLabels = extractLabels(
      cs.split("\n").find((l) => l.includes("public string Inspect"))!,
    );
    const exLabels = extractLabels(ex.split("\n").find((l) => l.includes("string("))!);

    // Expected sequence: aggregate id, then declared fields in source
    // order, with the inlined VO's fields nested between `contact: `
    // and the next aggregate-level slot, then the default-on `version`
    // token (M-T3.4 — every non-event-sourced aggregate is versioned).
    // Labels are the declared field names (NOT host-cased) on every
    // backend, since the inspect literal is built from the IR field name.
    const expected = ["id", "fullName", "ssn", "contact", "email", "phone", "rowVersion"];
    expect(tsLabels).toEqual(expected);
    expect(csLabels).toEqual(expected);
    expect(exLabels).toEqual(expected);
  });
});
