// ---------------------------------------------------------------------------
// `loom.async-effect-subject-unsupported` — the TARGET-AGNOSTIC `match await`
// subject gate (audit F66, wave C2 packet 2i).
//
// `match await <subject> { … }` lowers to a `variant-match` statement, and every
// frontend renderer resolves the subject the same way: an aggregate INSTANCE
// operation, optionally api-qualified.  None of them renders anything else — and
// before this gate each failed differently, none of them honestly:
//
//   react / vue / svelte / angular  `await Promise.reject(new Error("no remote
//     op for variant-match"))` — a guaranteed unhandled rejection on every
//     invocation, from a `.ddd` reporting `0 error(s), 0 warning(s)`.
//   phoenixLiveView                 `renderVariantMatchStmt` THROWS at codegen.
//   feliz / flutter                 refused honestly — but behind a
//     `dep.platform !== "feliz"` check, which is exactly what made the same
//     model legal on React and illegal on Feliz.
//
// The classifier was already target-neutral (`ir/util/feliz-async-effect.ts`);
// this is the promotion, not a new analysis.  The statement form cannot instead
// reuse `loom.match-non-union-subject`: a `StmtIR.variant-match`'s `subjectType`
// comes from the typing pass, so an awaited api-handle call reaches it already
// typed — `variant-match-subject-type.test.ts` pins that.  This gate is
// SHAPE-based.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { parseString } from "../_helpers/parse.js";
import { designClauseFor } from "../fixtures/corpus/backends.js";

const CODE = "loom.async-effect-subject-unsupported";
const FELIZ_CODE = "loom.feliz-async-effect-unsupported";

const SYS = (platform: string, port: number, actionBody: string, host = "page") =>
  bindUiApis(`
system Shop {
  subdomain Sales {
    context Ordering has handlers {
      aggregate Order {
        code: string
        operation place() { code := "x" }
      }
    }
  }
  api SalesApi has routes(of: Sales)
  storage primarySql { type: postgres }
  resource orderingState { for: Ordering, kind: state, use: primarySql }
  ui Web {
${
  host === "page"
    ? `    page OrderDetail(id: Order id) {
      route: "/orders/:id"
      state { message: string = "" }
      action submit() {
${actionBody}
      }
      body: Stack { Button { "Place", onClick: submit } }
    }`
    : `    component Panel() {
      state { message: string = "" }
      action submit() {
${actionBody}
      }
      body: Stack { Button { "Place", onClick: submit } }
    }
    page OrderDetail(id: Order id) {
      route: "/orders/:id"
      body: Stack { Panel { } }
    }`
}
  }
  deployable api { platform: node contexts: [Ordering] dataSources: [orderingState] serves: SalesApi port: 3000 }
  deployable web { platform: ${platform}${designClauseFor(platform)} targets: api ui: Web port: ${port} }
}`);

async function codes(source: string): Promise<string[]> {
  const { model, errors } = await parseString(source);
  if (errors.length) throw new Error(`unexpected parse errors:\n${errors.join("\n")}`);
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .map((d) => d.code)
    .filter((c): c is string => c !== undefined);
}

const GOOD = `        match await SalesApi.Order.place() {
          Order o => { message := o.code }
        }`;
const PLAIN_FIELD = `        match await message {
          Order o => { message := o.code }
        }`;

// Every frontend platform that can host a ui, by its deployable spelling.  The
// point of the row is that the answer is the SAME on all of them.
const FRONTENDS = [
  ["web", 3001], // react / vue / svelte / angular all ride the web host
  ["feliz", 3005],
  ["flutter", 3006],
] as const satisfies readonly (readonly [string, number])[];

describe("loom.async-effect-subject-unsupported — one answer on every frontend", () => {
  for (const [platform, port] of FRONTENDS) {
    it(`REFUSES a non-instance-op subject on \`platform: ${platform}\``, async () => {
      const cs = await codes(SYS(platform, port, PLAIN_FIELD));
      expect(cs, platform).toContain(CODE);
    });

    it(`ACCEPTS the supported shape on \`platform: ${platform}\``, async () => {
      const cs = await codes(SYS(platform, port, GOOD));
      expect(cs, platform).not.toContain(CODE);
    });
  }

  it("the react/web arm is the F66 REGRESSION: it used to validate clean", async () => {
    // The exact model the audit ran.  Before the promotion this was
    // `0 error(s), 0 warning(s)` and `order_detail.tsx` carried
    // `await Promise.reject(new Error("no remote op for variant-match"))`.
    const cs = await codes(SYS("web", 3001, PLAIN_FIELD));
    expect(cs.filter((c) => c === CODE)).toHaveLength(1);
  });
});

describe("the Feliz row keeps only its own, genuinely Feliz-specific case", () => {
  it("a COMPONENT-hosted effect with a GOOD subject still raises the Feliz code", async () => {
    const cs = await codes(SYS("feliz", 3005, GOOD, "component"));
    expect(cs).toContain(FELIZ_CODE);
    expect(cs).not.toContain(CODE);
  });

  it("a component-hosted effect with a BAD subject raises the neutral code ONLY", async () => {
    // One statement, one blocker named — the subject is the target-agnostic
    // problem, and reporting the component-host limit too would send the author
    // to fix the wrong thing first.
    const cs = await codes(SYS("feliz", 3005, PLAIN_FIELD, "component"));
    expect(cs).toContain(CODE);
    expect(cs).not.toContain(FELIZ_CODE);
  });

  it("a PAGE-hosted effect with a bad subject no longer raises the Feliz code", async () => {
    const cs = await codes(SYS("feliz", 3005, PLAIN_FIELD));
    expect(cs).toContain(CODE);
    expect(cs).not.toContain(FELIZ_CODE);
  });
});

// ---------------------------------------------------------------------------
// The SUBJECT CENSUS (wave C2 packet 2l).  The row's `what` used to say "a
// workflow, a collection read or a plain state field" from reading the
// classifier.  This pins what is actually REACHABLE, by spelling each candidate
// and running the pipeline — which matters because the row's drain condition
// depends on it: only ONE of the three is buildable, so the row does not reach
// zero by building and re-classes `scope` when the workflow subject lands.
//
// Two shapes a reader might expect in this population are NOT in it: a dotted
// workflow (`<api>.<Workflow>.run(…)`) and a domain-service call are both
// refused EARLIER, by scope resolution ("Aggregate 'X' not found in api"), so
// they never reach the classifier and are somebody else's gate.
// ---------------------------------------------------------------------------

const CENSUS_SYS = (actionBody: string) =>
  bindUiApis(`
system Subj {
  api A has routes(of: D)
  subdomain D { context C has handlers {
    error Rejected { reason: string }
    aggregate Order is optimisticallyConcurrent, has crud {
      code: string
      operation confirm(): Order or Rejected { code := "c" }
    }
    command OpenOrder { code: string }
    commandHandler OpenOrder(cmd: OpenOrder): Order id {
      let o = Order.create(code: cmd.code)
      return o.id
    }

    workflow Settle {
      create(code: string) {
        send OpenOrder { code: code }
      }
    }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  ui App {
    page Edit {
      route: "/edit/:id"
      state { message: string = "" }
      action go() {
${actionBody}
      }
      body: Stack { Heading { "Edit", level: 1 }, Button { "go", onClick: go } }
    }
  }
  deployable api { platform: node, contexts: [C], dataSources: [st], serves: A, port: 8080 }
  deployable web { platform: web design: mantine, targets: api, ui: App, port: 3006 }
}`);

const CENSUS_ARMS = `{
          Order o    => { message := o.code }
          Rejected r => { message := r.reason }
        }`;

describe("the reachable subject population — exactly three shapes", () => {
  it("(1) a WORKFLOW run — the ONE drainable subject", async () => {
    const cs = await codes(CENSUS_SYS(`        match await Shop.Settle(code: "x") ${CENSUS_ARMS}`));
    expect(cs).toContain(CODE);
  });

  it("(2) a COLLECTION read — permanent nonsense, no command to await", async () => {
    const cs = await codes(CENSUS_SYS(`        match await A.Order.all ${CENSUS_ARMS}`));
    expect(cs).toContain(CODE);
  });

  it("(3) a plain STATE field — permanent nonsense", async () => {
    const cs = await codes(CENSUS_SYS(`        match await message ${CENSUS_ARMS}`));
    expect(cs).toContain(CODE);
  });

  it("CONTROL: a declared aggregate instance op is clean, and so is a STANDARD op", async () => {
    // The standard-op control is the one that separates this row from
    // `loom.flutter-action-body-unsupported`: `create` resolves fine on a JS
    // frontend and is refused only on Flutter, whose async-effect emitter
    // resolves through `agg.operations` (M-T1.32 half 2).
    expect(
      await codes(CENSUS_SYS(`        match await A.Order.confirm() ${CENSUS_ARMS}`)),
    ).not.toContain(CODE);
    expect(
      await codes(CENSUS_SYS(`        match await A.Order.create(code: "x") ${CENSUS_ARMS}`)),
    ).not.toContain(CODE);
  });
});
