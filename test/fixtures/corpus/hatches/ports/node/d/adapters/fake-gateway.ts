// The fake payment provider the `ports` fixture binds.  It numbers the charges
// it makes and keeps each answer under its effect key, so a charge repeated
// under the same key answers the first number again and makes no new charge.
import type { Billing$PaymentGateway, FakeGatewaySettings } from "../platform/resources/ports";

const byKey = new Map<string, string>();

export function fakeGateway(_settings: FakeGatewaySettings): Billing$PaymentGateway {
  return {
    async charge(token, _amount, opts) {
      if (token === "boom") throw new Error("provider unreachable");
      if (token === "declined") return { type: "CardDeclined", reason: "insufficient funds" };
      const kept = byKey.get(opts.idempotencyKey);
      const ref = kept ?? `ch_${byKey.size + 1}`;
      byKey.set(opts.idempotencyKey, ref);
      return { type: "ChargeRef", ref };
    },
    async charges() {
      return byKey.size;
    },
  };
}
