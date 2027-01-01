// A `for x in xs` loop over a `let xs = Repo.run(<Criterion>(args))` bind
// inside a workflow REACTOR body — the notification fan-out shape.
//
// `src/generator/elixir/dispatch-emit.ts` (the reactor / event-create emitter,
// which is NOT the vanilla command emitter and NOT on the shared
// `_workflow/stmt-target.ts` spine) had no arm for `for-each` or `repo-run` at
// all.  Its `default:` THREW:
//
//   Error: dispatch-emit: unsupported reactor statement kind 'for-each'
//
// with no `loom.*` code, no `.ddd` file:line, and — because the throw escapes
// `generateSystemsFromLoom` — no partial output: the whole `generate system`
// run died, so every OTHER deployable in the system lost its emission too.
//
// It now emits the same `Enum.reduce_while/3` shape the vanilla command path
// does, so the first failing element halts the fan-out and threads `{:error, _}`
// up the handler's own `with`-chain.  Proven against a real compiler:
// `MIX_ENV=prod mix compile --warnings-as-errors` on the emitted project.
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const SRC = `system S { subdomain D { context Community has handlers {
  aggregate Member is optimisticallyConcurrent { handle: string  derived display: string = handle }
  aggregate Post is optimisticallyConcurrent { author: Member id  title: string  derived display: string = title }
  aggregate Follow is optimisticallyConcurrent { follower: Member id  followee: Member id  derived display: string = "f" }
  aggregate Note is optimisticallyConcurrent { member: Member id  post: Post id  derived display: string = "n" }
  criterion FollowersOf(who: Member id) of Follow = followee == who
  event PostPublished { post: Post id, author: Member id }
  channel Feed { carries: PostPublished  retention: ephemeral }
  command CreateNote { member: Member id  post: Post id }
  commandHandler CreateNote(cmd: CreateNote): Note id {
    let o = Note.create(member: cmd.member, post: cmd.post)
    return o.id
  }

  workflow FanOut {
    postId: Post id
    // A starter is REQUIRED: a reactor-only workflow never has an instance to
    // route to, so every inbound event logs event_unrouted and returns
    // (refused by loom.reactor-without-starter, M-T5.34 / audit #2864 G2).
    // This command create names the correlation field, so it is addressable.
    create(postId: Post id) { }
    on(e: PostPublished) by e.post {
      let fs = Follow.all(FollowersOf(e.author), page: { offset: 0, limit: 100 })
      for f in fs {
        send CreateNote { member: f.follower, post: e.post }
      }
    }
  }
} } api A has routes(of: D) storage pg { type: postgres }
  resource st { for: Community, kind: state, use: pg }
  deployable api { platform: elixir design: coreComponents contexts: [Community] serves: A resources: [st] port: 4000 } }`;

describe("phoenix reactor: `for x in xs` over a repo-run bind", () => {
  it("emits the whole system without throwing", async () => {
    // The regression in one line: this used to reject with
    // `dispatch-emit: unsupported reactor statement kind 'for-each'`.
    const files = await generateSystemFiles(SRC);
    expect(files.size).toBeGreaterThan(10);
  });
});

// The same loop carrying everything a reactor body can hold: a guard, a
// send, an `emit`, and a read of the saga row — all INSIDE the loop.
// Each is a distinct hazard for an emitter whose top-level assembler buckets
// lines by kind (`renderBody` puts every guard first and every dispatch last).
//
// The saga row is read ONLY from inside the loop, deliberately: that is the
// case `bodyUsesThis` used to miss (it had no `for-each` arm), and any
// top-level `state` reference would mask it.
const RICH = `system S { subdomain D { context Community has handlers {
  aggregate Member is optimisticallyConcurrent { handle: string  derived display: string = handle }
  aggregate Post is optimisticallyConcurrent { author: Member id  title: string  derived display: string = title }
  aggregate Follow is optimisticallyConcurrent { follower: Member id  followee: Member id  derived display: string = "f" }
  aggregate Note is optimisticallyConcurrent { member: Member id  post: Post id  seen: bool  derived display: string = "n" }
  criterion FollowersOf(who: Member id) of Follow = followee == who
  event PostPublished { post: Post id, author: Member id }
  event Notified { post: Post id, member: Member id }
  channel Feed { carries: [PostPublished, Notified], retention: ephemeral }
  command CreateNote { member: Member id  post: Post id  seen: bool }
  commandHandler CreateNote(cmd: CreateNote): Note id {
    let o = Note.create(member: cmd.member, post: cmd.post, seen: cmd.seen)
    return o.id
  }

  workflow FanOut {
    postId: Post id
    // A starter is REQUIRED: a reactor-only workflow never has an instance to
    // route to, so every inbound event logs event_unrouted and returns
    // (refused by loom.reactor-without-starter, M-T5.34 / audit #2864 G2).
    // This command create names the correlation field, so it is addressable.
    create(postId: Post id) { fanned := 0 }
    fanned: int
    on(e: PostPublished) by e.post {
      let fs = Follow.all(FollowersOf(e.author), page: { offset: 0, limit: 100 })
      for f in fs {
        precondition fanned >= 0
        send CreateNote { member: f.follower, post: e.post, seen: false }
        emit Notified { post: e.post, member: f.follower }
      }
    }
  }
} } api A has routes(of: D) storage pg { type: postgres }
  resource st { for: Community, kind: state, use: pg }
  deployable api { platform: elixir design: coreComponents contexts: [Community] serves: A resources: [st] port: 4000 } }`;

describe("phoenix reactor loop body: guard, emit and saga-state read", () => {
  async function rich(): Promise<string> {
    const files = await generateSystemFiles(RICH);
    return [...files.entries()].find(([k]) => k.endsWith("on_post_published.ex"))![1];
  }

  it("indents the nested with-chain's continuations under their own clause", async () => {
    const src = await rich();
    // `indent()` shifts every PHYSICAL line, but the with-chain assembler only
    // prefixes the FIRST line of a multi-line clause — so the loop body has to
    // be split on newlines before it is padded, or the nested chain's second
    // clause lands left of the `with` that opens it (valid Elixir, unreadable
    // output).
    const withLine = src.split("\n").find((l) => l.includes("with :ok <- (if state.fanned"))!;
    const nextClause = src
      .split("\n")
      .find((l) => l.trimStart().startsWith("{:ok, _} <- Api.WorkflowSends"))!;
    const col = (l: string) => l.length - l.trimStart().length;
    expect(col(nextClause)).toBe(col(withLine) + "with ".length);
  });
});
