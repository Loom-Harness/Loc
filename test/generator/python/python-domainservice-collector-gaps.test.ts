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
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { buildLoomModelUnchecked } from "../../_helpers/index.js";

// --- (b) own-state assign on an UNCORRELATED command workflow. -------------
const UNCORRELATED_OWN_STATE_SRC = `system PyUncorrelatedOwnState {
  subdomain C {
    context C with scaffoldHandlers {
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
  api A with scaffoldApi(of: C)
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
});
