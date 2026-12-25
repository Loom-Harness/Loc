// A `DeadLetter` read by criterion claims the rows it takes, so two concurrent
// bulk retries never count one row twice.  Spelling only: the behavioural tiers
// run on a single connection, where no lock can be observed.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

const SOURCE = readFileSync("test/behavioral/dead-letters.ddd", "utf8");

const repository = async (platform: string): Promise<string> => {
  const files = await generateSystemFiles(
    SOURCE.replace("platform: node", `platform: ${platform}`),
  );
  const path = [...files.keys()].find((p) => p.endsWith("deadLetter.repository.ts"));
  return files.get(path ?? "") ?? "";
};

describe("the dead-letter criterion read", () => {
  it("locks and skips held rows on drizzle", async () => {
    expect(await repository("node")).toContain('.for("update", { skipLocked: true })');
  });

  it("locks them inside a transaction on MikroORM", async () => {
    expect(await repository("node { persistence: mikroorm }")).toContain(
      "isInTransaction() ? LockMode.PESSIMISTIC_PARTIAL_WRITE : undefined",
    );
  });
});
