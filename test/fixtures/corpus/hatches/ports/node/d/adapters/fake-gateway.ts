// The fake payment provider the `ports` fixture binds.  It numbers the charges
// it makes and keeps each answer under its effect key, so a charge repeated
// under the same key answers the first number again and makes no new charge.
// It fails the first notify of each charge, so a reaction that notifies is
// delivered twice.
import { fetchOutside } from "../platform/fetch-outside";
import type { Billing$PaymentGateway, FakeGatewaySettings } from "../platform/resources/ports";

const byKey = new Map<string, string>();
const notified = new Set<string>();
let calls = 0;
let lastKey = "";

export function fakeGateway(_settings: FakeGatewaySettings): Billing$PaymentGateway {
  return {
    async charge(token, _amount, opts) {
      calls += 1;
      lastKey = opts.idempotencyKey;
      if (token === "boom") throw new Error("provider unreachable");
      if (token === "declined") return { type: "CardDeclined", reason: "insufficient funds" };
      const kept = byKey.get(opts.idempotencyKey);
      const ref = kept ?? `ch_${byKey.size + 1}`;
      byKey.set(opts.idempotencyKey, ref);
      return { type: "ChargeRef", ref };
    },
    async notify(ref, _opts) {
      if (!notified.has(ref)) {
        notified.add(ref);
        throw new Error("notice not delivered");
      }
    },
    async charges() {
      return byKey.size;
    },
    async calls() {
      return calls;
    },
    async lastKey() {
      return lastKey;
    },
    async reach(url) {
      const answer = await fetchOutside(url);
      if (answer.refused) return { type: "AddressRefused", reason: answer.refused };
      return { type: "Reached", status: answer.response.status };
    },
  };
}
