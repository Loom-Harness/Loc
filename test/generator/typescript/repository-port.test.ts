// Repository PORTS (hexagonal architecture — audit S7).  The generated domain
// layer must depend on a domain-owned repository PORT, not the concrete infra
// repository.  These pins assert: the context's `repository-ports.ts` is
// emitted, the concrete `<Agg>Repository` `implements` its port, the port is
// ORM-neutral (no Drizzle vocabulary), it has the reads only, and presentation
// (`toWire`) is excluded.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

const SRC = `
  system S {
    subdomain D { context C has handlers {
      aggregate Order is optimisticallyConcurrent, has crud { total: int }
      criterion OrdersByMin(m: int) of Order = this.total > m
      query ListByMin { m: int }
      queryHandler ListByMin(q: ListByMin): Order[] {
        let r = Order.all(OrdersByMin(q.m))
        return r
      }
    }}
    storage primary { type: postgres }
    resource cState { for: C, kind: state, use: primary }
    deployable web { platform: node  contexts: [C]  dataSources: [cState]  port: 3000   serves: none
}
  }
`;

let cache: Map<string, string> | undefined;
async function files(): Promise<Map<string, string>> {
  cache ??= await generateSystemFiles(SRC);
  return cache;
}

function get(map: Map<string, string>, suffix: string): string {
  const k = [...map.keys()].find((key) => key.endsWith(suffix));
  expect(k, `${suffix} not emitted`).toBeDefined();
  return map.get(k!)!;
}

describe("repository ports (audit S7)", () => {
  it("emits the context's repository-ports.ts with a per-aggregate interface", async () => {
    const port = get(await files(), "c/repository-ports.ts");
    expect(port).toBeDefined();
    expect(port).toContain("export interface OrderRepositoryPort {");
    // The reads, each criterion's included, answering read-only rows.
    expect(port).toContain("findById(id: Ids.OrderId): Promise<LoadedOrder | null>;");
    expect(port).toContain("getById(id: Ids.OrderId): Promise<LoadedOrder>;");
    expect(port).toContain("findManyByIds(ids: Ids.OrderId[]): Promise<LoadedOrder[]>;");
    const [reads, handed] = port.split(
      "export interface HandedOrderRepository extends OrderRepositoryPort {",
    );
    expect(reads).not.toMatch(/^ {2}(save|insert|remove|delete)\(/m);
    // A handler's body stores only what a gated function returned.
    expect(handed!.match(/^ {2}\w+\(row: \w+|^ {2}delete\(/gm)).toEqual([
      "  save(row: ChangedOrder",
      "  insert(row: NewOrder",
      "  remove(row: RemovedOrder",
    ]);
    expect(port).toContain(
      "findOrdersByMin(m: number, page?: { offset?: number; limit?: number }): Promise<LoadedOrder[]>;",
    );
  });

  it("the port is ORM-neutral (no Drizzle vocabulary) and excludes presentation (toWire)", async () => {
    const port = get(await files(), "c/repository-ports.ts");
    expect(port).not.toContain("drizzle");
    expect(port).not.toContain("NodePgDatabase");
    expect(port).not.toContain("schema");
    expect(port).not.toContain("toWire");
  });

  it("the concrete repository implements its port (compile-proven adapter)", async () => {
    const repo = get(await files(), "c/order.repository.ts");
    expect(repo).toContain(
      "export class OrderRepository implements OrderRepositoryPort, HandedOrderRepository {",
    );
    expect(repo).toMatch(
      /import type \{\s*HandedOrderRepository,\s*OrderRepositoryPort,?\s*\} from "\.\/repository-ports";/,
    );
  });
});
