// ---------------------------------------------------------------------------
// Lifecycle stamps scope to their aggregate, and a stamp value may read that
// aggregate — on all five backends.
//
// The model carries TWO stamping aggregates: `Note` stamps `author` from a
// principal claim, `Ticket` stamps `dueAt` from its own `function` plus the
// `auditable` columns.  Two invariants every backend must hold:
//
//   1. Per-aggregate scope.  A `Ticket` insert never receives `author`, a
//      `Note` insert never receives `dueAt` or the audit columns — a single
//      context-wide stamp helper would hand every insert every aggregate's
//      columns.
//   2. Self reads evaluate against the instance being persisted: a bare
//      `this.slaHours()` in a free function fails tsc and 500s every create,
//      an unbound `record` in the elixir repository does not compile, and a
//      java `@CreatedDate` would overwrite the computed `dueAt` with the clock.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/index.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const source = (platform: string, shape = ""): string => `system Desk {
  user { id: string  role: string }
  subdomain S {
    context Support has handlers {
      enum Priority { Low, Urgent }
      aggregate Note is optimisticallyConcurrent, has crud {
        body: string
        author: string managed
        stamp onCreate { author := currentUser.id }
      }
      aggregate Ticket has crud is timestamped, attributed, optimisticallyConcurrent {
        subject: string
        priority: Priority = Low
        dueAt: datetime managed
        function slaHours(): int = match { priority == Urgent => 4, else => 72 }
        stamp onCreate { dueAt := now() + hours(slaHours()) }
      }
    }
  }
  api A has routes(of: S)
  storage primary { type: postgres }
  resource st { for: Support, kind: state, use: primary${shape ? `, shape: { Ticket: ${shape} }` : ""} }
  deployable api1 {
    platform: ${platformSource(platform)}
    contexts: [Support]
    dataSources: [st]
    serves: A
    port: 8081
    auth: required
  }
}
`;

function build(platform: string): Promise<Map<string, string>> {
  return generateSystemFiles(source(platform));
}

function find(files: Map<string, string>, re: RegExp): string {
  for (const [k, v] of files) if (re.test(k)) return v;
  throw new Error(`no file matched ${re}`);
}

/** The body of the top-level declaration that starts with `head`, up to the
 *  next line that closes it at column 0 (`}`) or a blank line for Elixir. */
function block(src: string, head: string): string {
  const start = src.indexOf(head);
  expect(start, `no "${head}" in:\n${src}`).toBeGreaterThanOrEqual(0);
  const end = src.indexOf("\n}\n", start);
  return src.slice(start, end < 0 ? undefined : end);
}

describe("node — one stamp helper pair per aggregate", () => {
  it("each aggregate's helper carries only its own stamped columns", async () => {
    const helper = find(await build("node"), /platform\/audit-stamp\.ts$/);
    const noteInsert = block(helper, "export function stampInsertNote");
    expect(noteInsert).toContain("author: currentUser.id");
    expect(noteInsert).not.toContain("dueAt");
    expect(noteInsert).not.toContain("createdAt");
    const ticketInsert = block(helper, "export function stampInsertTicket");
    expect(ticketInsert).toContain("dueAt:");
    expect(ticketInsert).toContain("createdAt: new Date()");
    expect(ticketInsert).not.toContain("author");
    // No merged, context-wide helper survives.
    expect(helper).not.toMatch(/export function stampInsert</);
  });

  it("a self-reading stamp renders against the domain instance the save passes", async () => {
    const files = await build("node");
    const helper = find(files, /platform\/audit-stamp\.ts$/);
    const ticketInsert = block(helper, "export function stampInsertTicket");
    expect(ticketInsert).toContain("(row: T, aggregate: Ticket): T {");
    expect(ticketInsert).toContain("aggregate.slaHours()");
    expect(helper).not.toContain("this.");
    expect(helper).toContain('import type { Ticket } from "../support/ticket";');
    // The update helper has no self-reading stamp, so it takes no instance.
    expect(block(helper, "export function stampUpdateTicket")).toContain("(row: T): Partial<T> {");

    const ticketRepo = find(files, /\/ticket\.repository\.ts$/);
    expect(ticketRepo).toContain(
      'import {\n  stampInsertTicket,\n  stampUpdateTicket,\n} from "../platform/audit-stamp";',
    );
    expect(ticketRepo).toMatch(
      /\.values\(aggregate\._applyInsertStamps\(stampInsertTicket\(\{[\s\S]*?rowVersion: 1 \}, aggregate\)\)\)/,
    );
    expect(ticketRepo).toMatch(
      /\.set\(aggregate\._applyUpdateStamps\(stampUpdateTicket\(\{[\s\S]*?rowVersion: expected \+ 1 \}\)\)\)/,
    );

    const noteRepo = find(files, /\/note\.repository\.ts$/);
    expect(noteRepo).toMatch(
      /\.values\(aggregate\._applyInsertStamps\(stampInsertNote\(\{[\s\S]*?rowVersion: 1 \}\)\)\)/,
    );
  });

  it("the mikroorm adapter calls the same per-aggregate helpers", async () => {
    const files = await generateSystemFiles(
      source("node").replace("platform: node", "platform: node { persistence: mikroorm }"),
    );
    const ticketRepo = find(files, /\/ticket\.repository\.ts$/);
    expect(ticketRepo).toMatch(
      /em\.insert\(TicketRow, aggregate\._applyInsertStamps\(stampInsertTicket\([\s\S]*?, aggregate\)\)\);/,
    );
    expect(find(files, /\/note\.repository\.ts$/)).toMatch(
      /em\.insert\(NoteRow, aggregate\._applyInsertStamps\(stampInsertNote\([\s\S]*?rowVersion: 1 \}\)\)\);/,
    );
  });
});

describe("loom.stamp-reads-aggregate-unsupported", () => {
  const diagnose = async (platform: string, shape: string) =>
    validateLoomModel(await buildLoomModel(source(platform, shape)))
      .filter((d) => d.code === "loom.stamp-reads-aggregate-unsupported")
      .map((d) => d.message);

  it("stays silent for the relational elixir shape and for document on other backends", async () => {
    expect(await diagnose("elixir", "")).toEqual([]);
    expect(await diagnose("node", "document")).toEqual([]);
  });
});
