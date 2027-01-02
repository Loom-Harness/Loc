// Wiring no booted tier reaches yet: the broker consumer each backend starts on
// a deployable whose only consumer of a broker event is a projection fold.
//
// Why the string tier: observing it means booting two deployables around a
// broker, which the behavioural legs do not do yet (#5613).  The claim moves to
// `channels-broker-projection`'s behavioural block once they do.  (That the
// node boot chain folds is behavioural already: `projection-explicit-dispatcher`
// on the mikroorm leg, which boots the generated entrypoint.)

import { describe, expect, it } from "vitest";
import { dotnetFile } from "../_helpers/dotnet-layout.js";
import { generateSystemFiles } from "../_helpers/index.js";
import type { Backend } from "../fixtures/corpus/backends.js";
import { corpusSourceFor } from "../fixtures/corpus/harness.js";

async function files(fixture: string, backend: Backend): Promise<Map<string, string>> {
  return generateSystemFiles(corpusSourceFor(fixture, backend));
}

function file(out: Map<string, string>, path: string): string {
  const text = dotnetFile(out, path);
  if (text === undefined) throw new Error(`not emitted: ${path}`);
  return text;
}

describe("a projection-only broker consumer runs a broker consumer on every backend", () => {
  const fixture = "channels-broker-projection";

  it("node: boot starts the consumer into a chain that folds", async () => {
    const boot = file(await files(fixture, "node"), "ship-api/host/boot.ts");
    expect(boot).toContain(
      "startChannelConsumers(channelTransports, consumedEvents, (event, envelope) => queueConsumedDelivery(db, event, envelope, null), (address, envelope) => keepEnvelope(db, address, envelope))",
    );
    // The relay hands the queued rows to the folds.
    expect(boot).toMatch(/startOutboxRelay\(db, \(work\) => .*projectionTee\(work, /);
    expect(boot).toMatch(/const consumedEvents = projectionTee\(db, /);
  });
});

describe("node: the outbox relay runs whenever the deployable has an outbox tier", () => {
  // The durable event is raised in one hosted context and consumed by a saga in
  // another.  Request-path capture and the relay must agree, or the captured
  // rows are never drained.  Booted witness: C2's node legs of
  // saga-redelivery-e2e; the corpus `test e2e` vocabulary cannot wait on the
  // asynchronous relay.
  it("a cross-context consumer starts the relay", async () => {
    const boot = file(await files("saga-durable-cross-context", "node"), "d/host/boot.ts");
    expect(boot).toContain(
      "const stopOutboxRelay = startOutboxRelay(db, (work) => createInProcessDispatcher(work, { raise: raisedOn(work) }));",
    );
    expect(boot).toContain("createApp(db, createOutboxDispatcher(requestEvents))");
  });
});

describe("node: a consumer of a foreign durable channel dedupes its folds", () => {
  // `shipApi` hosts no durable channel; it folds an event the wired durable
  // `Lifecycle` channel carries, which a broker may redeliver.  The fold claims
  // the inbox, and with no outbox relay on the deployable boot runs the
  // inbox's retention purge itself.  The saga, event-sourced and purge cases
  // are behavioural (`test/e2e/support/redelivery-witness.ts`); no booted leg
  // folds a foreign durable channel's event yet, so this wiring is asserted
  // here.
  it("claims in the consumer inbox and boots the inbox purge", async () => {
    const out = await files("channels-broker-projection", "node");
    expect(file(out, "ship-api/host/projections.store.ts")).toContain("_inbox");
    expect(file(out, "ship-api/host/boot.ts")).toContain("startInboxPurge(db)");
  });
});
