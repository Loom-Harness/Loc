// The row-scope fact (`src/ir/plan/row-scope.ts`): its parts per aggregate and
// access, the absent-claim rewrite `authzTruth`, `systemAdmits`, and the pin
// that the composite enrichment stores is the fact's own rendering.

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { readScopeFor } from "../../../src/ir/enrich/read-scope.js";
import {
  authzTruth,
  composeRowScope,
  isPolicyShaped,
  principalIdType,
  type RowScopePolicy,
  rowScope,
  systemAdmits,
} from "../../../src/ir/plan/row-scope.js";
import type {
  EnrichedBoundedContextIR,
  EnrichedLoomModel,
  ExprIR,
} from "../../../src/ir/types/loom-ir.js";
import { loweredAggregate } from "../../../src/ir/types/lowered.js";
import { isDenyFilter } from "../../../src/ir/util/tenant-stance.js";
import { buildLoomModel, enrichedContexts } from "../../_helpers/ir.js";
import { platformSource } from "../../fixtures/corpus/backends.js";
import { CORPUS } from "../../fixtures/corpus/manifest.js";

const CORPUS_DIR = path.resolve(__dirname, "../../fixtures/corpus");

/** A compact infix spelling of a predicate, for readable assertions. */
function show(e: ExprIR): string {
  switch (e.kind) {
    case "paren":
      return `(${show(e.inner)})`;
    case "unary":
      return `${e.op}${show(e.operand)}`;
    case "binary":
      return `${show(e.left)} ${e.op} ${show(e.right)}`;
    case "member":
      return `${show(e.receiver)}.${e.member}`;
    case "ref":
      return e.name;
    case "this":
      return "this";
    case "literal":
      return e.lit === "string" ? JSON.stringify(e.value) : e.value;
    default:
      return `<${e.kind}>`;
  }
}

function policyOf(ctx: EnrichedBoundedContextIR): RowScopePolicy {
  return {
    policyReadLevels: ctx.policyReadLevels ?? [],
    policyWriteLevels: ctx.policyWriteLevels ?? [],
    policyRowRules: ctx.policyRowRules ?? [],
    policyDenies: ctx.policyDenies ?? [],
  };
}

const SRC = `
system R {
  roles { auditor manager clerk lead admin }
  user { id: string  tenantId: string  role: string  dept: string? }
  subdomain S {
    tenancy using Org
    context C {
      aggregate Org is optimisticallyConcurrent, has crud { name: string }
      aggregate Note is tenantOwned, timestamped, attributed, softDeletable, optimisticallyConcurrent has crud { body: string }
      aggregate Doc is tenantOwned, optimisticallyConcurrent has crud { title: string }
      aggregate DocShare is tenantOwned, optimisticallyConcurrent has crud { doc: Doc id  grantee: string }
      aggregate Memo is tenantOwned, optimisticallyConcurrent has crud { text: string }
      aggregate Task is tenantOwned, optimisticallyConcurrent has crud { done: bool }
      aggregate Ledger is tenantOwned, optimisticallyConcurrent has crud { total: int }
      policy {
        allow on Org when currentUser.role == auditor
        allow local on Note when currentUser.role == manager
        allow own on Note when currentUser.role == clerk
        allow on Doc as d where exists DocShare as s where s.doc == d.id and s.tenantId == d.tenantId and s.grantee == currentUser.tenantId
        allow local on Task as t when currentUser.role == lead where t.done
        deny write on Memo
      }
      policy { write Org requires currentUser.role == admin }
    }
  }
}

language Domain { term Org { plural: Orgs } term Note { plural: Notes } term Doc { plural: Docs } term DocShare { plural: DocShares } term Memo { plural: Memos } term Task { plural: Tasks } term Ledger { plural: Ledgers } }
`;

async function fixture(): Promise<{ loom: EnrichedLoomModel; ctx: EnrichedBoundedContextIR }> {
  const loom = await buildLoomModel(SRC);
  const ctx = enrichedContexts(loom).find((c) => c.name === "C")!;
  return { loom, ctx };
}

describe("rowScope — the parts of the law", () => {
  it("splits Note into base, floor, the caller's reach arms and the `own` narrowing", async () => {
    const { loom, ctx } = await fixture();
    const note = ctx.aggregates.find((a) => a.name === "Note")!;
    const s = rowScope(note, "read", policyOf(ctx), principalIdType(loom.systems[0]));
    expect(s.floor && show(s.floor)).toBe("this.tenantId == currentUser.operatingTenant");
    expect(s.base.length).toBe(1); // softDeletable
    // A caller no `when` admits reaches nothing: there is no fallback arm.
    expect(s.reachArms.map((a) => [a.level, a.fallback, a.when.map(show)])).toEqual([
      ["local", false, ['(currentUser.role == "manager")']],
      ["own", false, ['(currentUser.role == "clerk")']],
    ]);
    expect(s.ownCreator && show(s.ownCreator)).toBe("this.createdBy == currentUser.id");
    expect(s.shares).toEqual([]);
    expect(s.deny).toBe(false);
    expect(isPolicyShaped(s)).toBe(true);
  });

  it("puts a share among the shares, on the access it names", async () => {
    const { loom, ctx } = await fixture();
    const doc = ctx.aggregates.find((a) => a.name === "Doc")!;
    const id = principalIdType(loom.systems[0]);
    const read = rowScope(doc, "read", policyOf(ctx), id);
    const write = rowScope(doc, "write", policyOf(ctx), id);
    expect(read.shares.map(show)).toEqual(["<exists>"]);
    expect(write.shares).toEqual([]);
    expect(read.reachArms).toEqual([{ level: "local", when: [], fallback: true }]);
    expect(show(composeRowScope(read)!)).toBe(
      "(this.tenantId == currentUser.operatingTenant) or (<exists>)",
    );
    // No write share: the write scope is the floor alone.
    expect(show(composeRowScope(write)!)).toBe("this.tenantId == currentUser.operatingTenant");
  });

  it("narrows a level rule's arm by its `where`", async () => {
    const { loom, ctx } = await fixture();
    const task = ctx.aggregates.find((a) => a.name === "Task")!;
    const s = rowScope(task, "read", policyOf(ctx), principalIdType(loom.systems[0]));
    expect(s.reachArms.map((a) => a.rows && show(a.rows))).toEqual(["(this.done)"]);
    expect(isPolicyShaped(s)).toBe(true);
    expect(show(composeRowScope(s)!)).toBe(
      '(currentUser.role == "lead") and ((this.tenantId == currentUser.operatingTenant) and (this.done))',
    );
  });

  it("marks a write deny on writes only, and a read deny on both", async () => {
    const { loom, ctx } = await fixture();
    const memo = ctx.aggregates.find((a) => a.name === "Memo")!;
    const id = principalIdType(loom.systems[0]);
    expect(rowScope(memo, "read", policyOf(ctx), id).deny).toBe(false);
    expect(rowScope(memo, "write", policyOf(ctx), id).deny).toBe(true);
    const policy = policyOf(ctx);
    const readDeny = {
      ...policy,
      policyDenies: [{ ...policy.policyDenies[0]!, access: "read" as const }],
    };
    expect(rowScope(memo, "write", readDeny, id).deny).toBe(true);
    expect(rowScope(memo, "read", readDeny, id).deny).toBe(true);
  });

  it("adds the registry rung as an arm without the floor, keeping the `local` fallback", async () => {
    const { loom, ctx } = await fixture();
    const org = ctx.aggregates.find((a) => a.name === "Org")!;
    const id = principalIdType(loom.systems[0]);
    const read = rowScope(org, "read", policyOf(ctx), id);
    expect(read.reachArms.map((a) => [a.level, a.fallback, a.when.map(show)])).toEqual([
      ["local", true, []],
      ["crossTenant", false, ['(currentUser.role == "auditor")']],
    ]);
    expect(isPolicyShaped(read)).toBe(true);
    expect(show(composeRowScope(read)!)).toBe(
      '(this.id == currentUser.operatingTenant) or (currentUser.role == "auditor")',
    );
    // The system principal's reach is the floor alone, rung or not.
    expect(show(composeRowScope(read, { principal: "system" })!)).toBe(
      "this.id == currentUser.operatingTenant",
    );
    // The read rung opens reads only: the write scope is the bare floor.
    expect(isPolicyShaped(rowScope(org, "write", policyOf(ctx), id))).toBe(false);
  });

  it("gives the system principal the whole floor: its reach is everything", async () => {
    const { loom, ctx } = await fixture();
    const note = ctx.aggregates.find((a) => a.name === "Note")!;
    const s = rowScope(note, "read", policyOf(ctx), principalIdType(loom.systems[0]));
    expect(show(composeRowScope(s, { principal: "system" })!)).toBe(
      "this.tenantId == currentUser.operatingTenant",
    );
  });

  it("leaves an aggregate no rule names at the bare floor", async () => {
    const { loom, ctx } = await fixture();
    const ledger = ctx.aggregates.find((a) => a.name === "Ledger")!;
    const s = rowScope(ledger, "read", policyOf(ctx), principalIdType(loom.systems[0]));
    expect(isPolicyShaped(s)).toBe(false);
  });
});

describe("authzTruth — an absent claim is unknown", () => {
  const user = { kind: "ref", name: "currentUser", refKind: "current-user" } as ExprIR;
  const claim = (m: string): ExprIR => ({ kind: "member", receiver: user, member: m }) as ExprIR;
  const str = (v: string): ExprIR => ({ kind: "literal", lit: "string", value: v });
  const nul: ExprIR = { kind: "literal", lit: "null", value: "null" };
  const bin = (op: string, l: ExprIR, r: ExprIR): ExprIR =>
    ({ kind: "binary", op, left: l, right: r }) as ExprIR;
  const not = (e: ExprIR): ExprIR => ({ kind: "unary", op: "!", operand: e }) as ExprIR;
  const roleIs = bin("==", claim("role"), str("clerk"));

  it("admits only on a definitely-true answer", () => {
    expect(show(authzTruth(roleIs, "admit"))).toBe(
      '(currentUser.role != null) and (currentUser.role == "clerk")',
    );
  });

  it("lets a deny remove unless the answer is definitely false", () => {
    expect(show(authzTruth(roleIs, "deny"))).toBe(
      'not ((currentUser.role != null) and (currentUser.role != "clerk"))',
    );
  });

  it("swaps the questions under `!`", () => {
    expect(show(authzTruth(not(roleIs), "admit"))).toBe(
      '(currentUser.role != null) and (currentUser.role != "clerk")',
    );
  });

  it("leaves an explicit null comparison and a claim-free predicate alone", () => {
    const absent = bin("==", claim("dept"), nul);
    expect(show(authzTruth(absent, "admit"))).toBe("currentUser.dept == null");
    const isSys = claim("isSystem");
    expect(authzTruth(isSys, "admit")).toBe(isSys);
  });

  it("guards each atom of a disjunction by the claims it reads", () => {
    const e = bin("||", roleIs, bin("==", claim("dept"), str("ops")));
    expect(show(authzTruth(e, "admit"))).toBe(
      '((currentUser.role != null) and (currentUser.role == "clerk")) or ((currentUser.dept != null) and (currentUser.dept == "ops"))',
    );
  });

  it("systemAdmits: the system principal passes a gate only through `isSystem`", () => {
    const isSys = claim("isSystem");
    expect(systemAdmits(roleIs)).toBe(false);
    expect(systemAdmits(not(roleIs))).toBe(false);
    expect(systemAdmits(isSys)).toBe(true);
    expect(systemAdmits(not(isSys))).toBe(false);
    expect(systemAdmits(bin("||", isSys, roleIs))).toBe(true);
    expect(systemAdmits(bin("&&", isSys, roleIs))).toBe(false);
    expect(systemAdmits(bin("==", claim("dept"), nul))).toBe(true);
  });
});

describe("the composite enrichment stores is the fact's rendering (corpus)", () => {
  const ids = CORPUS.map((f) => f.id).filter((id) =>
    /policy\s*\{|shareable|tenantOwned|multitenancy/.test(
      fs.readFileSync(path.join(CORPUS_DIR, `${id}.ddd`), "utf8"),
    ),
  );

  it("covers the policy fixtures", () => {
    expect(ids).toEqual(expect.arrayContaining(["policy-row-rules", "shareable", "policy-deny"]));
  });

  it.each(ids)("%s", async (id) => {
    const src = fs.readFileSync(path.join(CORPUS_DIR, `${id}.ddd`), "utf8");
    const loom = await buildLoomModel(src.replaceAll("__PLATFORM__", platformSource("node")));
    const idType = principalIdType(loom.systems[0]);
    for (const ctx of enrichedContexts(loom)) {
      const rules = policyOf(ctx);
      for (const agg of ctx.aggregates) {
        expect(
          readScopeFor(agg, ctx.aggregates, { policy: { rules, principalIdType: idType } }),
        ).toEqual(readScopeFor(agg, ctx.aggregates));
        if (agg.tenancyFloor === undefined) continue;
        const write = rowScope(agg, "write", rules, idType);
        const stored = loweredAggregate(agg).writeScopeFilter!;
        if (isDenyFilter(stored)) {
          expect(write.deny).toBe(true);
        } else {
          expect(stored).toEqual(composeRowScope(write));
        }
      }
    }
  });
});
