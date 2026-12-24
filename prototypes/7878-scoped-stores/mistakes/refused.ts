// Each statement is a mistake `tsc` refuses in the converted app.  `tsc.mjs`
// copies this file in; an `@ts-expect-error` that refuses nothing is itself an
// error, so the file compiles only while every one of them is refused.
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { type SignedIn } from "../platform/auth/callers";
import type { User } from "../platform/auth/user-types";
import { anonymousScope, type Db, systemScope, tenantScope } from "../platform/store";
import { type Delivery, withWork, type Work } from "../platform/work";
import { openOrders, OrderRepository } from "./order.repository";

declare const db: Db;
declare const delivery: Delivery;
declare const user: User;
declare const work: Work<SignedIn>;

// Opened without a scope: at boot, with the database alone, with nothing.
// @ts-expect-error
export const atBoot = openOrders(db);
// @ts-expect-error
export const bare = new OrderRepository();
// @ts-expect-error
export const oldWay = new OrderRepository(db, delivery);

// Opened for a caller that has no tenant-owned rows.
// @ts-expect-error
void withWork(db, anonymousScope(), delivery, async (nobody) => openOrders(nobody).all(1, 20, "id", "asc"));
// @ts-expect-error
void withWork(db, systemScope("report"), delivery, async (system) => openOrders(system).all(1, 20, "id", "asc"));
// @ts-expect-error
void withWork(db, tenantScope("acme", "report"), delivery, async (one) => openOrders(one).all(1, 20, "id", "asc"));

// A caller made by hand, or changed by copying the real one.
// @ts-expect-error
openOrders(work.as({ kind: "principal", user, tenant: "globex", enteredFrom: null }));
// @ts-expect-error
openOrders(work.as({ ...work.caller, tenant: "globex" }));
// @ts-expect-error
work.caller.tenant = "globex";

// A work made by hand, or copied with another caller.
// @ts-expect-error
openOrders({ caller: work.caller, run: work.run, transaction: work.transaction, raise: work.raise, as: work.as, on: work.on, apart: work.apart });
// @ts-expect-error
openOrders({ ...work });
// @ts-expect-error
export const made = new Work(db, db, work.caller, delivery);

// A query beside the stores.
// @ts-expect-error
void work.run((handle) => handle.select());
// @ts-expect-error
export const handle: NodePgDatabase = db;

// The ambient caller.
// @ts-expect-error
import { requireCurrentUser } from "../platform/auth/middleware";
export { requireCurrentUser };

// What a hand-written body may not do with the work it is handed.
declare const ctx: import("./import-order-handler-contract").ImportOrderCtx;
void openOrders(ctx.work).all(1, 20, "id", "asc"); // passing it on is fine
// @ts-expect-error
void ctx.work.transaction(async () => {});
// @ts-expect-error
void ctx.work.as(work.caller);
// @ts-expect-error
void ctx.work.apart(systemScope("mine"));
// @ts-expect-error
void ctx.work.run(async (handle) => handle);
