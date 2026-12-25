// The localDisk object-store fake: one empty directory per resource under the
// env name the backends read, and an observe() that lists stored objects but
// not the metadata files a backend keeps beside them.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resourceHostEnvVar } from "../../../src/util/resource-env.js";
import { start } from "./local-disk.mjs";

describe("localDisk fake", () => {
  it("hands each resource its own directory and lists its objects, not their metadata", async () => {
    const fake = await start({ resources: [{ name: "orderFiles" }, { name: "avatars" }] });
    try {
      expect(fake.kind).toBe("files");
      const orders = fake.env[resourceHostEnvVar("localDisk", "orderFiles") as string] as string;
      const avatars = fake.env[resourceHostEnvVar("localDisk", "avatars") as string] as string;
      expect(orders).not.toBe(avatars);
      expect(await fake.observe()).toEqual([]);

      writeFileSync(join(orders, "orders_b"), "bb");
      writeFileSync(join(orders, "orders_b.meta.json"), "{}");
      writeFileSync(join(orders, "orders_a"), "a");
      writeFileSync(join(orders, "orders_a.meta"), "text/plain");
      mkdirSync(join(avatars, "nested"));
      writeFileSync(join(avatars, "nested", "x"), "xyz");
      expect(await fake.observe()).toEqual([
        { resource: "avatars", key: "nested/x", size: 3 },
        { resource: "orderFiles", key: "orders_a", size: 1 },
        { resource: "orderFiles", key: "orders_b", size: 2 },
      ]);

      // Minted keys are random and spelled per backend: listed by size alone.
      const uuid = "a8dc2146-631e-4b05-85e1-2a8cf15effc0";
      writeFileSync(join(orders, `${"f".repeat(32)}~${"0".repeat(32)}~${uuid}`), "xxxx");
      writeFileSync(join(orders, uuid), "yyy");
      expect((await fake.observe()).filter((f) => f.key === "{minted}")).toEqual([
        { resource: "orderFiles", key: "{minted}", size: 3 },
        { resource: "orderFiles", key: "{minted}", size: 4 },
      ]);

      await fake.reset();
      expect(await fake.observe()).toEqual([]);
    } finally {
      await fake.stop();
    }
  });
});
