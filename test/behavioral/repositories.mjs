// A generated repository for a harness that holds rows longer than one entry: it keeps two
// copies of a row, or saves one after another connection deleted it.  An app refuses a row
// of another entry, so each call here is an entry of its own, which the row it takes is
// handed over to as if loaded there.
//
//   const open = repositories({ withWork, deliveryOf, pass, asLoaded });
//   const orders = open(OrderRepository, { db, caller, events, tenant: "tenant" });
//   await orders.insert(Order.create({ … }));
//
// `tenant` is the member that names the tenant of a tenant-owned row.

export const repositories =
  ({ withWork, deliveryOf, pass, asLoaded }) =>
  (Repository, { db, caller, events = { dispatch: async () => {} }, tenant }) => {
    const makes = {
      insert: (work, row) => pass(work, row, "new", tenant),
      save: (work, row) => pass(work, asLoaded(work, row, tenant), "changed"),
      remove: (work, row) => pass(work, asLoaded(work, row, tenant), "removed"),
    };
    return new Proxy(Repository.prototype, {
      get: (methods, name) =>
        name in methods && name !== "then"
          ? (...args) =>
              withWork(db, caller, deliveryOf(events), async (work) => {
                const made = makes[name];
                if (made) made(work, args[0]);
                return new Repository(work)[name](...args);
              })
          : undefined,
    });
  };

/** The same imports in a harness's bundle, from the app generated at `dir`. */
export const importRepositories = (dir) => {
  const from = (path) => JSON.stringify(`${dir}/${path}`);
  return `
import { deliveryOf } from ${from("platform/delivery.ts")};
import { asLoaded, pass } from ${from("platform/gate.ts")};
import { withWork } from ${from("platform/work.ts")};
import { repositories } from ${JSON.stringify(new URL("./repositories.mjs", import.meta.url).pathname)};
const repository = repositories({ withWork, deliveryOf, pass, asLoaded });`;
};
