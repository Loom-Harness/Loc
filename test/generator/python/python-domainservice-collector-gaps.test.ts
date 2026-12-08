// M-T6.50 — Python saga / workflow emission holes: three collector gaps that
// shipped `F821` into the generated app (https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/new-plan/T6-backend-parity.md
// § M-T6.50).  One class of bug, three sites:
//
//   (a) `dispatch-builder.ts` (the saga-handler file, `app/dispatch.py`)
//       never called `domainServiceImportLinesForWorkflow` — a saga `on(…)`
//       handler calling a domain service emitted a BARE function name with
//       no import (ruff F821 / NameError at first delivery).
//   (b) An own-state assign (`field := value`) in an UNCORRELATED command
//       workflow has no instance row to land in; it is refused at phase ⑦
//       (`loom.workflow-uncorrelated-state-write`).
//   (c) `collectStmtExprImports` (emit/domain-service.ts) hand-enumerated 10
//       of the 11 `StmtIR` kinds, missing `variant-match`.  The collector is
//       gone (M-T9.84 — imports derive from the rendered text); (c) now pins
//       that derivation per statement kind.
import { describe, expect, it } from "vitest";
import { renderPyStatements } from "../../../src/generator/python/render-stmt.js";
import type { ExprIR, StmtIR } from "../../../src/ir/types/loom-ir.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { buildLoomModelUnchecked, generateSystemFiles } from "../../_helpers/index.js";
import { pyDerivedImports } from "../../_helpers/py-imports.js";
import { pyFile } from "../../_helpers/python-layout.js";

const fileEndingWith = (files: Map<string, string>, suffix: string): string => {
  {
    const f = pyFile(files, suffix);
    if (f !== undefined) return f;
  }
  throw new Error(`no file ending in ${suffix}; have ${[...files.keys()].join(", ")}`);
};

// --- (a) a saga `on(...)` handler's domain-service call needs its import. --
const SAGA_SVC_SRC = `system PyDispatchSvc {
  subdomain C {
    context C {
      aggregate Order { status: string }
      repository Orders for Order {}
      event OrderPlaced { order: Order id, at: datetime }
      channel Lifecycle { carries: OrderPlaced  delivery: broadcast  retention: ephemeral }
      domainService Retry {
        operation nextAttempt(n: int): int { return n + 1 }
      }
      workflow ShipmentSaga {
        shipmentId: Order id
        attempts: int
        create(p: OrderPlaced) by p.order { attempts := 1 }
        on(e: OrderPlaced) by e.order { attempts := Retry.nextAttempt(attempts) }
      }
    }
  }
  api A from C
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: python  contexts: [C]  dataSources: [st]  serves: A  port: 4000 }
}`;

describe("M-T6.50 (a) — dispatch.py imports a saga on()-handler's domain-service call", () => {
  it("emits the from app.domain.services.retry import next_attempt line", async () => {
    const dispatch = fileEndingWith(await generateSystemFiles(SAGA_SVC_SRC), "app/dispatch.py");
    expect(dispatch).toContain("next_attempt(state.attempts)");
    expect(dispatch).toMatch(/from app\.\w+\.domain import [^\n]*\bnext_attempt\b/);
  });
});

// --- (b) own-state assign on an UNCORRELATED command workflow. -------------
const UNCORRELATED_OWN_STATE_SRC = `system PyUncorrelatedOwnState {
  subdomain C {
    context C {
      aggregate Order { status: string }
      repository Orders for Order {}
      domainService Fee {
        operation quote(base: int): int { return base + 1 }
      }
      workflow Tally {
        total: int
        create(base: int) { total := Fee.quote(base) }
      }
    }
  }
  api A from C
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: python  contexts: [C]  dataSources: [st]  serves: A  port: 4000 }
}`;

describe("M-T6.50 (b) — uncorrelated command-workflow own-state", () => {
  it("an own-state WRITE is refused: there is no instance row to keep it", async () => {
    const loom = await buildLoomModelUnchecked(
      UNCORRELATED_OWN_STATE_SRC,
      "the subject is the phase-7 refusal of this shape",
    );
    expect(validateLoomModel(loom).map((d) => d.code)).toContain(
      "loom.workflow-uncorrelated-state-write",
    );
  });

  it("declares no dead SimpleNamespace when the create body never touches own state", async () => {
    const SRC = `system PyNoOwnState {
      subdomain C {
        context C {
          aggregate Order { status: string }
          repository Orders for Order {}
          workflow Ping {
            hits: int
            create() { }
          }
        }
      }
      api A from C
      storage pg { type: postgres }
      resource st { for: C, kind: state, use: pg }
      deployable d { platform: python  contexts: [C]  dataSources: [st]  serves: A  port: 4000 }
    }`;
    const wf = fileEndingWith(await generateSystemFiles(SRC), "app/http/workflows_routes.py");
    expect(wf).not.toContain("SimpleNamespace");
  });
});

// --- (c) imports are derived from the rendered statement (M-T9.84). -------
// The hand collector this pinned (`collectStmtExprImports`) is gone: a
// statement's imports are now read off the text it renders, so there is no
// second walk to miss a kind — a nested one (a `match` arm) included.
const moneyLit: ExprIR = { kind: "literal", lit: "money", value: "1.00" };

describe("M-T6.50 (c) — every statement kind derives the imports its rendered text uses", () => {
  it("a money literal under any ordinary statement kind imports Decimal", () => {
    const cases: StmtIR[] = [
      { kind: "precondition", expr: moneyLit, source: "x" },
      { kind: "let", name: "x", expr: moneyLit, type: { kind: "primitive", name: "money" } },
      {
        kind: "assign",
        target: { segments: ["x"] },
        value: moneyLit,
        targetType: { kind: "primitive", name: "money" },
      },
      { kind: "call", target: "function", name: "f", args: [moneyLit] },
      { kind: "expression", expr: moneyLit },
      { kind: "return", value: moneyLit },
    ];
    for (const stmt of cases) {
      expect(pyDerivedImports(renderPyStatements([stmt])), stmt.kind).toContain("decimal.Decimal");
    }
  });

  it("a money literal nested in a statement `match` arm imports Decimal", () => {
    const stmt: StmtIR = {
      kind: "variant-match",
      subject: { kind: "ref", name: "outcome", refKind: "let" },
      subjectType: {
        kind: "union",
        variants: [
          { kind: "entity", name: "A", declKind: "aggregate" },
          { kind: "entity", name: "B", declKind: "aggregate" },
        ],
      },
      arms: [
        {
          varType: { kind: "entity", name: "A", declKind: "aggregate" },
          body: [{ kind: "return", value: moneyLit }],
        },
      ],
      elseBody: [{ kind: "return", value: moneyLit }],
    };
    expect(pyDerivedImports(renderPyStatements([stmt]))).toContain("decimal.Decimal");
  });
});
