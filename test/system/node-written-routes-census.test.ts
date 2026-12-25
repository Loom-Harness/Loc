// A live backend serves only the routes an api writes: every operation of a node
// deployable's wire contract is a `route` of an api it serves (`routes(of:)`
// writes them; `unfold` shows them).  A frozen backend still derives.
//
// The one read with no written form is a query-time projection with a parameter
// a query string does not carry as one scalar (`isUnwritableProjectionRead`);
// no model below declares one (issue #8611).

import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { explicitRouteSlot } from "../../src/ir/util/api-surface.js";
import { apisServedBy } from "../../src/ir/util/routed-handler.js";
import { renderSystemOpenApi } from "../../src/system/openapi.js";
import { serviceSlug } from "../../src/util/service-slug.js";
import { expectReach } from "../_helpers/census-reach.js";
import { dddSourceOf } from "../_helpers/ddd-corpus.js";
import { buildLoomModel } from "../_helpers/ir.js";

const DIRS = ["test/behavioral", "test/fixtures/corpus"];

/** A template the behavioural runner fills with a frontend before parsing. */
const TEMPLATE = /__(FRAMEWORK|FRONTEND|DESIGN)__/;

describe("a node deployable serves only written routes", () => {
  it("every operation of every node wire contract is a written route", async () => {
    const derived: string[] = [];
    let operations = 0;
    for (const dir of DIRS) {
      for (const file of readdirSync(dir).filter((f) => f.endsWith(".ddd"))) {
        const source = dddSourceOf(`${dir}/${file}`);
        if (TEMPLATE.test(source)) continue;
        const loom = await buildLoomModel(source);
        for (const sys of loom.systems) {
          const documents = renderSystemOpenApi(sys);
          for (const d of sys.deployables.filter((d) => d.platform.startsWith("node"))) {
            const document = documents.get(serviceSlug(d.name));
            if (!document) continue;
            const written = new Set(
              apisServedBy(d, sys.apis).flatMap((a) => a.routes.map(explicitRouteSlot)),
            );
            for (const [path, byMethod] of Object.entries(JSON.parse(document).paths)) {
              for (const method of Object.keys(byMethod as object)) {
                operations++;
                const slot = `${method} ${path.replace(/\{[^}]*\}/g, "{}")}`;
                if (!written.has(slot)) derived.push(`${dir}/${file} ${d.name}: ${slot}`);
              }
            }
          }
        }
      }
    }
    expect(derived).toEqual([]);
    // The sweep reaches the models: a loader that reads nothing passes nothing.
    expectReach("node operations checked for a written route", operations, 3000);
  }, 1_200_000);
});
