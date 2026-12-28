// A generated module that reads the principal off hono's context fails the generation
// (`request-caller.ts`).  Every generated project runs through the refusal, so the corpus
// suites prove that no emitter needs it lifted; this file proves that it fires.
import { describe, expect, it } from "vitest";
import { TsOutputMap } from "../../../src/generator/typescript/ts-output.js";

const write = (path: string, line: string) => () => new TsOutputMap("t").set(path, `${line}\n`);

const READS = [
  'const u = c.get("currentUser");',
  'const u = (c as unknown as { get(k: "currentUser"): User }).get("currentUser");',
  'const u = (c as unknown as { get(k: "currentUser"): User | undefined }).get(\n  "currentUser",\n);',
];

describe("the caller of a request", () => {
  it.each(READS)("is not read off hono's context: %s", (line) => {
    for (const path of ["sales-api/routes.ts", "host/realtime.ts", "platform/auth/handshake.ts"])
      expect(write(path, line), path).toThrow(/reads the caller off the request's context/);
  });

  it.each(READS)("is put on the work by the sign-in modules alone: %s", (line) => {
    for (const path of ["platform/auth/middleware.ts", "platform/auth/callers.ts"])
      expect(write(path, line), path).not.toThrow();
  });

  it("is read off the work anywhere", () => {
    const line = "const currentUser = work.caller.user;";
    expect(write("sales-api/routes.ts", line)).not.toThrow();
  });
});
