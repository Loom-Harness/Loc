// Regression: a bare reference to a ROOT-LEVEL (ambient) enum value
// inside a workflow body must resolve to the qualified runtime const.
//
// Root-level `enum X { … }` declared outside any context is an ambient
// shared kernel.  A workflow that constructs an aggregate with such an
// enum value (`Task.create({ priority: Normal })`) references the value by
// bare name.  Enrichment folds root enums into each context, but that runs
// AFTER lowering, and in a multi-file project the enum lives in a sibling
// document — so lowering's context-local enum scan never saw it and the
// value lowered to an unresolved ref, rendering as a bare, undefined
// `Normal` (TS2304 "Cannot find name 'Normal'", a bundle/runtime error).
// `lowerProject` now indexes the project-global ambient enums so the value
// resolves to `Priority.Normal` and the enum is imported.
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const SRC = `
  enum Priority { Low, Normal, High }

  system Sys {
    subdomain Ops {
      context Ops has handlers {
        aggregate Task {
          title: string
          priority: Priority
        }
        command CreateTask { title: string  priority: Priority }
        commandHandler CreateTask(cmd: CreateTask): Task id {
          let o = Task.create(title: cmd.title, priority: cmd.priority)
          return o.id
        }

        workflow makeTask transactional: default {
          create(title: string) {
            send CreateTask { title: title, priority: Normal }
          }
        }
      }
    }
  api OpsApi has routes(of: Ops)
    storage primary { type: postgres }
    resource opsState { for: Ops, kind: state, use: primary }
    deployable api { platform: node
      contexts: [Ops]
      dataSources: [opsState]
      port: 3000 serves: OpsApi
    }
  }
`;

async function workflowsFile(): Promise<string> {
  const files = await generateSystemFiles(SRC);
  const path = [...files.keys()].find((k) => k.endsWith("/host/workflows.ts"));
  expect(path, "workflows.ts not emitted").toBeDefined();
  return files.get(path!)!;
}

describe("Hono workflow — ambient root-enum value resolves qualified", () => {
  it("renders the kernel enum value as Enum.Value and imports the enum", async () => {
    const wf = await workflowsFile();
    expect(wf).toContain("priority: Priority.Normal");
    expect(wf).not.toMatch(/priority:\s*Normal\b/);
    // The enum const must be imported (it's referenced as a runtime value).
    expect(wf).toMatch(/import\s*\{[^}]*\bPriority\b[^}]*\}\s*from\s*"\.\/value-objects"/);
  });
});
