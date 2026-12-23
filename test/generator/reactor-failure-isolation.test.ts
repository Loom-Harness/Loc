// H-28 (helpdesk eval): a reactor that throws must not fail the command whose
// event it reacts to — the request path isolates it (logs `reactor_failed`),
// while the outbox relay / broker consumer keep a RAISING dispatcher, because
// their retry / redelivery / dead-letter bookkeeping rides the throw.
//
// The runtime proof is the behavioural `reactor-failure` corpus case (all five
// backends, booted).  This pins the emitted SHAPE in the fast tier, both
// halves: the request path isolates, and the relay path does not.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { dotnetPaths } from "../_helpers/dotnet-layout.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const FIXTURE = readFileSync(
  new URL("../fixtures/corpus/reactor-failure.ddd", import.meta.url),
  "utf8",
);

/** The fixture on `platform`, optionally with its channel made durable — the
 *  shape that wires the outbox relay next to the request path. */
const source = (platform: string, durable = false): string => {
  const s = FIXTURE.replace("__PLATFORM__", platformSource(platform));
  return durable ? s.replace("retention: ephemeral", "retention: work") : s;
};

const file = (files: Map<string, string>, suffix: string): string => {
  const hitPath = dotnetPaths(files, suffix)[0];
  const hit = hitPath === undefined ? undefined : ([hitPath, files.get(hitPath)!] as const);
  expect(hit, `no ${suffix} emitted`).toBeDefined();
  return hit![1];
};

describe("reactor failure isolation — node", () => {
  it("createApp's default dispatcher isolates; the factory logs reactor_failed", async () => {
    const files = await generateSystemFiles(source("node"));
    expect(file(files, "host/app.ts")).toContain(
      "createInProcessDispatcher(db, { isolateReactorFailures: true",
    );
    const wf = file(files, "host/workflows.ts");
    expect(wf).toContain("if (!opts.isolateReactorFailures) return run();");
    expect(wf).toContain('event: "reactor_failed"');
    expect(wf).toMatch(/await runReactor\(opts, "askForRatingStartTicketResolved", event, /);
  });

  it("the relay drives the raising instance; the request path its isolating twin", async () => {
    const boot = file(await generateSystemFiles(source("node", true)), "d/host/boot.ts");
    // Absence: nothing on this boot reads a shared dispatcher instance.
    expect(boot).not.toContain("const inProcessEvents");
    expect(boot).toContain(
      "const requestEvents = realtimeTee(createInProcessDispatcher(db, { isolateReactorFailures: true, raise: raisedOn(db) }));",
    );
    expect(boot).toContain("createApp(db, createOutboxDispatcher(db, requestEvents))");
    expect(boot).toContain(
      "startOutboxRelay(db, (handle) => realtimeTee(createInProcessDispatcher(handle, { raise: raisedOn(handle) })))",
    );
  });
});
