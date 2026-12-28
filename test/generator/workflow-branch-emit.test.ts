import { describe, expect, it } from "vitest";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { workflowText } from "../_helpers/node-layout.js";
import { platformSource } from "../fixtures/corpus/backends.js";

// ---------------------------------------------------------------------------
// Claims-eval D4 — an `emit` nested in a workflow branch.
//
// "Does this workflow emit, and which events?" was a TOP-LEVEL scan on node
// and python, so an `emit` inside an `if let … { }` (or its `else`, or a
// subscription handler's `if let`) pushed onto a `workflowEvents` /
// `workflow_events` list that was never declared nor dispatched (tsc TS2304,
// mypy name-defined), and python never imported the event class.  The python
// subscription handler had the same blind spot for the repository an `if let`
// reads through (`ps` undefined) and for an emitted-but-unsubscribed event.
// All of them now ride `workflowEmits` / `walkWorkflowStmtsDeep`.
// ---------------------------------------------------------------------------

const SRC = (platform: string): string => `
system R { subdomain S { context A has handlers {
  aggregate P has crud {
    name: string
    operation kick() { emit Kick { p: id, name: name } }
  }
  criterion Named(n: string) of P = name == n
  event Hit { at: datetime }
  event Missed { at: datetime }
  event Looped { at: datetime }
  event Reacted { at: datetime }
  event Kick { p: P id, name: string }
  channel Life { carries: [Kick, Reacted] delivery: broadcast retention: ephemeral }
  workflow ThenEmit transactional: default { create(n: string) {
    if let p = P.find(Named(n)) { emit Hit { at: now() } }
  } }
  workflow ElseEmit { create(n: string) {
    if let p = P.find(Named(n)) { precondition true } else { emit Missed { at: now() } }
  } }
  workflow LoopEmit { create(n: string) {
    let xs = P.all(Named(n), page: { offset: 0, limit: 10 })
    for x in xs { emit Looped { at: now() } }
  } }
  workflow React { pId: P id
    create(k: Kick) by k.p {
      if let p = P.find(Named(k.name)) { emit Reacted { at: now() } }
    }
  }
} }
  api SApi has routes(of: S)
  storage primary { type: postgres }
  resource a { for: A, kind: state, use: primary }
  deployable api { platform: ${platformSource(platform)}, contexts: [A], dataSources: [a], port: 3000 serves: SApi }
}
`;

async function build(platform: string): Promise<Map<string, string>> {
  return generateSystemFiles(SRC(platform));
}

/** The text from `start` up to (not including) the next `end` after it. */
function slice(src: string, start: string, end: string): string {
  const i = src.indexOf(start);
  expect(i, `missing ${start}`).toBeGreaterThanOrEqual(0);
  const j = src.indexOf(end, i + start.length);
  return src.slice(i, j < 0 ? undefined : j);
}

describe("workflow emit inside a branch (D4)", () => {
  it("node: each branch-emitting start declares, pushes and raises its events", async () => {
    const wf = workflowText(await build("node"));
    for (const [name, event] of [
      ["ThenEmit", "Hit"],
      ["ElseEmit", "Missed"],
      ["LoopEmit", "Looped"],
    ] as const) {
      const start = slice(wf, `export async function start${name}(`, "\n}\n");
      const decl = start.indexOf("const workflowEvents: Events.DomainEvent[] = [];");
      const push = start.indexOf(`workflowEvents.push({ type: "${event}"`);
      const drain = start.indexOf("await work.raise(raisedBy(work.caller, workflowEvents));");
      expect(decl, `${name}: workflowEvents declared`).toBeGreaterThanOrEqual(0);
      expect(push, `${name}: push`).toBeGreaterThan(decl);
      expect(drain, `${name}: raised after the body`).toBeGreaterThan(push);
    }
  });

  it("node: a transactional workflow raises its branch event in its transaction", async () => {
    // That a `work` sends it out only after the commit is the kit's (`test/kit`).
    const wf = workflowText(await build("node"));
    const start = slice(wf, "export async function startThenEmit(", "\n}\n");
    const open = start.indexOf("await work.transaction(async (work) => {");
    const raise = start.indexOf("await work.raise(");
    expect(start.indexOf('workflowEvents.push({ type: "Hit"')).toBeGreaterThan(open);
    expect(raise).toBeGreaterThan(open);
    expect(raise).toBeLessThan(start.indexOf("\n  });\n", open));
  });

  it("node: a subscription handler with an `if let` emit declares + raises", async () => {
    const wf = workflowText(await build("node"));
    const fn = slice(wf, "async function reactStartKickApply(", "\n}\n");
    expect(fn).toContain("const workflowEvents: Events.DomainEvent[] = [];");
    expect(fn).toContain('workflowEvents.push({ type: "Reacted"');
    expect(fn).toContain("await work.raise(raisedBy(work.caller, workflowEvents));");
  });
});
