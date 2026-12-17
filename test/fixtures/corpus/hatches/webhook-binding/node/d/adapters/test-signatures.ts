// The fake signing provider the `webhook-binding` fixture binds.  A signature
// is the hex HMAC-SHA256 of the exact payload under a fixed test secret, the
// secret a real adapter would read from its setting.
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Billing$Signatures, TestSignaturesSettings } from "../platform/resources/ports";

const SECRET = "whsec_loom_test";

export function testSignatures(_settings: TestSignaturesSettings): Billing$Signatures {
  return {
    async verify(payload, signature) {
      const expected = createHmac("sha256", SECRET).update(payload).digest();
      const given = Buffer.from(signature, "hex");
      return given.length === expected.length && timingSafeEqual(given, expected);
    },
  };
}
