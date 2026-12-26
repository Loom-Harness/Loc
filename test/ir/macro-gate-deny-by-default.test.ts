// A MACRO-emitted member can carry the authorization gate `denyByDefault`
// demands (audit `2026-09-10-eshop-dev-experience.md`, defect D1 / remediation
// G1).
//
// The defect: `ddd new --template crud`'s own starter, plus the `auth {}` block
// its own comment tells you to enable, was an UNSATISFIABLE model.  An
// aggregate `create` / `destroy` has NO header `requires` clause — the gate is
// a body STATEMENT — and under `has crud` that body belongs to the macro.
// So the six emitted commands could never be gated, and the only escape was
// deleting `has crud` and hand-writing all three members.
//
// The fix: the gate is NAMED ONCE as a function-form `policy` and handed to the
// macro that emits the members (`has crud(requires: CatalogManager)`).
// Nothing is inherited — an invisible aggregate- / context-level default gate
// was rejected — so the rule stays visible at the call site.
//
// These tests pin all three halves: the model validates clean, the gate reaches
// the create / update / destroy routes on more than one backend, and the
// diagnostic the author sees when they DON'T pass one names the macro and the
// parameter instead of a member they cannot edit.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { fileAt } from "../_helpers/java-layout.js";
import { parseString } from "../_helpers/parse.js";
import { platformSource } from "../fixtures/corpus/backends.js";

/** `ddd new --template crud`'s shape with the starter's own recommended
 *  posture turned on: the `auth {}` block its comment tells you to uncomment,
 *  the `user {}` block the next error asks for, and `auth: required` on the
 *  deployable.  `gate` is the `has crud(...)` argument list under test. */
function starter(opts: { policy?: string; crud: string; platform?: string }): string {
  return `
system Demo {
  roles { manager }
  auth {
    enforcement: denyByDefault
    oidc { issuer: env("OIDC_ISSUER") clientId: env("OIDC_CLIENT_ID") }
  }
  user { id: string role: string permissions: string[] }

  subdomain Core {
    context Projects has handlers {
      ${opts.policy ?? ""}
      aggregate Project ${opts.crud} {
        name: string
      }
      policy { read Project requires true }
    }
  }

  storage primary { type: postgres }
  resource appState { for: Projects, kind: state, use: primary }

  api CoreApi has routes(of: Core)
  deployable api {
    platform: ${platformSource(opts.platform ?? "node")},
    contexts: [Projects],
    dataSources: [appState],
    auth: required,
    port: 3000
    serves: CoreApi
  }
}
`;
}

const MANAGER = "policy Manager(): bool = currentUser.role == manager";

/** Every `loom.default-deny-ungated` message the IR validator raises. */
async function denyErrors(source: string): Promise<string[]> {
  const { model } = await parseString(source, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.severity === "error" && d.code === "loom.default-deny-ungated")
    .map((d) => d.message);
}

describe("crud(requires: <Policy>) under denyByDefault", () => {
  it("a bare `has crud` is still an unsatisfiable model — one error per emitted command", async () => {
    const errs = await denyErrors(starter({ crud: "has crud" }));
    // update + create + destroy: the three members the macro owns.
    expect(errs.length).toBe(3);
    expect(errs.join("\n")).toContain("Project.create");
    expect(errs.join("\n")).toContain("Project.update");
    expect(errs.join("\n")).toContain("Project.destroy");
  });

  it("that diagnostic names the MACRO and its `requires:` parameter, not a member the author cannot edit", async () => {
    const errs = await denyErrors(starter({ crud: "has crud" }));
    for (const msg of errs) {
      expect(msg).toContain("has crud(...)");
      expect(msg).toContain("has crud(requires: <Policy>)");
      // The pre-fix wording sent the author to a declaration header that does
      // not exist for a macro-emitted create/destroy.
      expect(msg).not.toContain("Add a `requires <expr>`");
    }
  });

  it("a hand-written member keeps the plain wording — the macro branch is not blanket", async () => {
    const errs = await denyErrors(
      starter({
        crud: "has crud(requires: Manager)",
        policy: MANAGER,
      }).replace("name: string\n      }", "name: string\n        operation touch() { }\n      }"),
    );
    expect(errs.length).toBe(1);
    expect(errs[0]).toContain("Project.touch");
    expect(errs[0]).toContain("Add a `requires <expr>`");
    expect(errs[0]).not.toContain("has crud");
  });

  it("the starter validates CLEAN once the gate is named and handed to the macro", async () => {
    const source = starter({ crud: "has crud(requires: Manager)", policy: MANAGER });
    const { model, errors } = await parseString(source);
    expect(errors).toEqual([]);
    const diags = validateLoomModel(enrichLoomModel(lowerModel(model))).filter(
      (d) => d.severity === "error",
    );
    expect(diags).toEqual([]);
  });
});

describe("the spliced gate reaches the generated routes", () => {
  /** The three route-bearing commands `crud` emits, per backend, with the
   *  file each backend renders them into. */
  const cases = [
    {
      platform: "node",
      file: "api/projects/project.gates.ts",
      // The update and the destroy check once more before they load the row.
      gates: 5,
      gate: 'if (!(((!work.caller.user.isSystem) && (work.caller.user.role === "manager")) as boolean)) throw new ForbiddenError("Forbidden: Manager()");',
      markers: ["function newProject", "function updateProject", "function destroyProject"],
    },
    {
      platform: "java",
      file: "api/src/main/java/com/loom/api/features/projects/ProjectService.java",
      gates: 3,
      gate: 'throw new ForbiddenException("Forbidden: Manager()")',
      markers: ["createProject", "public void update(", "destroyProject"],
    },
  ] as const;

  for (const c of cases) {
    it(`${c.platform}: create, update AND destroy each open with the policy check`, async () => {
      const files = await generateSystemFiles(
        starter({
          crud: "has crud(requires: Manager)",
          policy: MANAGER,
          platform: c.platform,
        }),
      );
      const src = fileAt(files, c.file);
      expect(src, `${c.file} not emitted; got ${[...files.keys()].join(", ")}`).toBeDefined();
      // One gate per emitted command — not one shared, not one missing.
      const hits = src!.split(c.gate).length - 1;
      expect(hits).toBe(c.gates);
      // …and each of the three commands is actually present in that file, so
      // the count above is over the members under test.
      for (const m of c.markers) expect(src).toContain(m);
    });
  }

  it("the 403 detail names the policy — a macro-emitted gate has no CST to read the label from", async () => {
    const files = await generateSystemFiles(
      starter({ crud: "has crud(requires: Manager)", policy: MANAGER }),
    );
    const src = files.get("api/projects/project.gates.ts")!;
    // `<expr>` is `cstText`'s placeholder for a node that was never parsed.
    expect(src).not.toContain("Forbidden: <expr>");
    expect(src).toContain('ForbiddenError("Forbidden: Manager()")');
  });
});

describe("what `requires:` refuses", () => {
  it("a parameterised policy — the macro has no arguments to pass it", async () => {
    const { doc } = await parseString(
      starter({
        crud: "has crud(requires: CanEdit)",
        policy: "policy CanEdit(cap: string): bool = currentUser.permissions.contains(cap)",
      }),
      { validate: true },
    );
    const codes = doc.diagnostics?.map((d) => d.code) ?? [];
    expect(codes).toContain("loom.macro-threw");
  });

  it("a read-ladder `policy { … }` block — it has no name to call and is not a bool gate", async () => {
    const { doc } = await parseString(
      starter({
        crud: "has crud(requires: Reach)",
        policy: "policy Reach { allow local on Project }",
      }),
      { validate: true },
    );
    const codes = doc.diagnostics?.map((d) => d.code) ?? [];
    expect(codes).toContain("loom.macro-arg-unresolved-ref");
  });
});

describe("softDelete(requires: <Policy>) — the same shape, the same fix", () => {
  const softDeleteStarter = (withClause: string) => `
system Demo {
  roles { manager }
  auth {
    enforcement: denyByDefault
    oidc { issuer: env("OIDC_ISSUER") clientId: env("OIDC_CLIENT_ID") }
  }
  user { id: string role: string }

  subdomain Core {
    context Projects has handlers {
      ${MANAGER}
      aggregate Project ${withClause} {
        name: string
      }
      policy { read Project requires true }
    }
  }

  storage primary { type: postgres }
  resource appState { for: Projects, kind: state, use: primary }

  api CoreApi has routes(of: Core)
  deployable api {
    platform: node, contexts: [Projects], dataSources: [appState],
    auth: required, port: 3000
    serves: CoreApi
  }
}
`;

  it("ungated, its two operations are the same unsatisfiable model", async () => {
    const errs = await denyErrors(softDeleteStarter("is softDeletable, has softDelete"));
    expect(errs.length).toBe(2);
    expect(errs.join("\n")).toContain("has softDelete(requires: <Policy>)");
  });

  it("gated, both `softDelete()` and `restore()` carry the policy check", async () => {
    const source = softDeleteStarter("is softDeletable, has softDelete(requires: Manager)");
    expect(await denyErrors(source)).toEqual([]);
    const files = await generateSystemFiles(source);
    const src = files.get("api/projects/project.gates.ts")!;
    const hits =
      src.split(
        'if (!(((!work.caller.user.isSystem) && (work.caller.user.role === "manager")) as boolean)) throw new ForbiddenError',
      ).length - 1;
    // Each checks once before the load and once at the act.
    expect(hits).toBe(4);
  });

  it("softDelete forwards the gate to every aggregate in the context", async () => {
    const errs = await denyErrors(`
system Demo {
  roles { manager }
  auth {
    enforcement: denyByDefault
    oidc { issuer: env("OIDC_ISSUER") clientId: env("OIDC_CLIENT_ID") }
  }
  user { id: string role: string }

  subdomain Core {
    context Projects has handlers, softDelete(requires: Manager) {
      ${MANAGER}
      aggregate Project { name: string }
      aggregate Note { text: string }
      policy { read Project requires true }
      policy { read Note requires true }
    }
  }

  storage primary { type: postgres }
  resource appState { for: Projects, kind: state, use: primary }

  api CoreApi has routes(of: Core)
  deployable api {
    platform: node, contexts: [Projects], dataSources: [appState],
    auth: required, port: 3000
    serves: CoreApi
  }
}
`);
    expect(errs).toEqual([]);
  });
});
