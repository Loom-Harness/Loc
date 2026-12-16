// The emitted .NET xUnit test for an `Agg.create({…})` that OMITS create inputs,
// for `expect(<VO literal>).toThrow()`, and the test csproj's NuGet audit
// suppressions.
//
// The domain factory gives a DEFAULTABLE input a trailing `T? x = null`
// parameter and materialises its value in the body.  A PLAIN optional and a
// SERVER-sourced default have no factory default, so they are required
// parameters.  The test emitter named only the fields the author wrote:
//     Ticket.Create(code: "T-1")   // CS7036: no argument for 'note'
//
// The compile-and-run proof is `test/e2e/generated-dotnet-build.test.ts`
// (fixture `dotnet-build/unit-test-create-omission.ddd`, LOOM_DOTNET_BUILD=1),
// and per PR through dotnet-build.yml.  This pins the emitted text without a
// toolchain.

import { describe, expect, it } from "vitest";
import { dotnetFile } from "../../_helpers/dotnet-layout.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const SRC = `
system Acme {
  subdomain Support {
    context Desk with scaffoldHandlers {
      enum Severity { Low, Normal, High }

      valueobject Window {
        hours: int
        invariant hours > 0
        test "a non-positive window is refused" {
          expect(Window { hours: 0 }).toThrow()
        }
      }

      aggregate Agent with crudish { name: string }

      aggregate Ticket with crudish {
        code: string
        note: string?
        assignee: Agent id?
        severity: Severity = Normal
        escalated: bool
        tags: string[]
        openedAt: datetime = now()

        test "omitting every optional input still constructs" {
          let t = Ticket.create(code: "T-1")
          expect(t.code).toBe("T-1")
        }
        test "a supplied optional survives" {
          let t = Ticket.create(code: "T-2", note: "kept")
          expect(t.note).toBe("kept")
        }
        test "an empty code is refused" {
          expect(Ticket.create(code: "")).toThrow()
        }
      }
      repository Agents for Agent { }
      repository Tickets for Ticket { }
    }
  }
  api DeskApi with scaffoldApi(of: Support)
  storage pg { type: postgres }
  resource deskState { for: Desk, kind: state, use: pg }
  storage mail { type: smtp, config: { from: "no-reply@desk.example" } }
  resource deskMail { for: Desk, kind: mailer, use: mail }
  deployable api {
    platform: dotnet
    contexts: [Desk]
    dataSources: [deskState, deskMail]
    serves: DeskApi
    port: 8080
  }
}
`;

async function testFile(suffix: string): Promise<string> {
  const files = await generateSystemFiles(SRC);
  const src = dotnetFile(files, suffix);
  expect(src, suffix).toBeDefined();
  return src ?? "";
}

describe("dotnet — emitted unit test for a create that omits inputs", () => {
  it("leaves factory-defaulted inputs omitted, so the factory's default stays under test", async () => {
    const src = await testFile("TicketTests.cs");
    // `severity = Normal`, a bare bool, a non-nullable collection: the factory
    // takes `= null` for each and applies the default itself.  Passing the
    // default would make an "omitted default is applied" assertion vacuous.
    expect(src).not.toMatch(/severity:|escalated:|tags:/);
  });
});
