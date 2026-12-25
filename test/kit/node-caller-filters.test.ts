// `kit/node/platform/caller-filters`: whose rows a MikroORM row filter answers.  That the
// generated repositories and filters use it is booted (`test/behavioral/repository-work.mjs`).
import { describe, expect, it } from "vitest";
import { managerFor, userOf } from "~/platform/caller-filters";

/** An entity manager as far as the filters see it: a fork copies the parameters. */
class Manager {
  readonly params: Record<string, unknown>;
  constructor(params: Record<string, unknown> = {}) {
    this.params = params;
  }
  fork(_options: { keepTransactionContext: true }): Manager {
    return new Manager({ ...this.params });
  }
  setFilterParams(name: string, args: Record<string, unknown>): void {
    this.params[name] = args;
  }
  getFilterParams(name: string): unknown {
    return this.params[name];
  }
}

const ann = { id: "ann" };
const bo = { id: "bo" };
const ambient = () => ann;

describe("node kit: the caller of a row filter", () => {
  it("is the one the repository handed over, on every manager forked from its own", () => {
    const own = managerFor(new Manager(), { kind: "principal", user: bo });
    expect(userOf(own, ambient)).toBe(bo);
    expect(userOf(own.fork({ keepTransactionContext: true }), ambient)).toBe(bo);
  });

  it("is the ambient user where nobody handed one over, the manager it came from included", () => {
    const shared = new Manager();
    managerFor(shared, { kind: "principal", user: bo });
    expect(userOf(shared, ambient)).toBe(ann);
  });

  it("is never the ambient user when the caller is nobody", () => {
    const own = managerFor(new Manager(), { kind: "anonymous" });
    expect(() => userOf(own, ambient)).toThrow(/signed-in user/);
    const again = managerFor(managerFor(new Manager(), { user: bo }), { kind: "anonymous" });
    expect(() => userOf(again, ambient)).toThrow(/signed-in user/);
  });
});
