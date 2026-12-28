// Aggregate events raised inside a `transactional` workflow dispatch only after
// the workflow's transaction COMMITS (banking-eval B-04).
//
// A repository dispatches the events it drained once its `save()` returns.
// That is right when the save owns its commit; inside a transactional workflow
// the save only writes into the workflow's open transaction (its own
// transaction is a savepoint), so a later failure — here a duplicate unique
// `reference` on the Transfer insert — rolls the debit back after `Debited`
// has already reached every consumer.  On node that was runtime-proven:
// 1×204 + 2×409 committed ONE debit but THREE reactor-written Audit rows.
//
// node: the repositories are opened on the `work` of the transaction,
//       which sends out what they raised once it has committed.
// .NET: the handler opens an ambient `DomainEventDeferral` scope before
//       `BeginTransactionAsync` and flushes it after `CommitAsync`; the
//       repository dispatch loops route through it.
//
// The node half is gated by the behavioural corpus case
// `test/fixtures/corpus/transactional-workflow-event-rollback.ddd`, which drives
// a committed and a rolled-back workflow and counts the reaction's rows.

import { describe, expect, it } from "vitest";
import { dotnetPaths } from "../_helpers/dotnet-layout.js";
import { generateSystemFiles } from "../_helpers/index.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const source = (platform: string): string => `system R {
  subdomain S { context C has handlers {
    event Debited { acct: Acct id, amount: money }
    aggregate Acct {
      name: string
      balance: money
      operation debit(amount: money) {
        precondition balance >= amount
        balance := balance - amount
        emit Debited { acct: id, amount: amount }
      }
    }
    aggregate Transfer { reference: string  source: Acct id  unique (reference) }
    aggregate Audit { note: string }
    command CreateAudit { note: string }
    commandHandler CreateAudit(cmd: CreateAudit): Audit id {
      let o = Audit.create(note: cmd.note)
      return o.id
    }

    workflow onDebit {
      a: Acct id
      create(e: Debited) by e.acct { send CreateAudit { note: "debited" } }
    }
    command CreateTransfer { reference: string  source: Acct id }
    commandHandler CreateTransfer(cmd: CreateTransfer): Transfer id {
      let o = Transfer.create(reference: cmd.reference, source: cmd.source)
      return o.id
    }

    workflow pay transactional: default {
      create(src: Acct id, reference: string) {
        send DebitAcct { id: src, amount: money("10") }
        send CreateTransfer { reference: reference, source: src }
      }
    }
  } }
  api SApi has routes(of: S)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: ${platformSource(platform)}, contexts: [C], dataSources: [st], port: 3000 serves: SApi }
}`;

const fileEnding = (files: Map<string, string>, suffix: string): string => {
  const hitPath = dotnetPaths(files, suffix)[0];
  const hit = hitPath === undefined ? undefined : ([hitPath, files.get(hitPath)!] as const);
  expect(hit, `no ${suffix} emitted`).toBeDefined();
  return hit![1];
};

describe(".NET: transactional workflow defers aggregate events past commit", () => {
  it("opens a DomainEventDeferral before the transaction and flushes it after commit", async () => {
    const files = await generateSystemFiles(source("dotnet"));
    const handler = fileEnding(files, "Application/Workflows/PayHandler.cs");
    const scope = handler.indexOf("using var deferral = DomainEventDeferral.Begin();");
    const begin = handler.indexOf("await using var tx = await _unitOfWork.BeginTransactionAsync(");
    const commit = handler.indexOf("await tx.CommitAsync(cancellationToken);");
    const rethrow = handler.indexOf("throw;", commit);
    const flush = handler.indexOf("await deferral.FlushAsync(cancellationToken);");
    expect(scope, "no deferral scope opened").toBeGreaterThan(-1);
    expect(begin).toBeGreaterThan(scope);
    expect(rethrow).toBeGreaterThan(commit);
    // After the rollback arm's rethrow: only the committed path reaches it.
    expect(flush, "the scope is never flushed after commit").toBeGreaterThan(rethrow);
  });
});
