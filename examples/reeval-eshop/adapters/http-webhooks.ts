// Hand-written half of the `Webhooks.WebhookCaller` port; copy to <out>/api/adapters/.
import { fetchOutside } from "../platform/fetch-outside";
import type { HttpWebhooksSettings, Webhooks$WebhookCaller } from "../platform/resources/ports";

const TOKEN_HEADER = "X-eshop-whtoken";

export function httpWebhooks(_settings: HttpWebhooksSettings): Webhooks$WebhookCaller {
  return {
    // The subscriber proves it owns the address by echoing the token.
    async checkGrant(grantUrl, token) {
      const answer = await fetchOutside(grantUrl, { method: "OPTIONS", headers: { [TOKEN_HEADER]: token } });
      if (answer.refused) return { type: "AddressRefused", reason: "The grant address cannot be used." };
      const { status, headers } = answer.response;
      if (status < 200 || status > 299 || (headers.get(TOKEN_HEADER) ?? "") !== token)
        return { type: "AddressRefused", reason: "The grant address did not return the token." };
      return { type: "Delivered", status };
    },
    async deliver(url, token, type, body, opts) {
      const answer = await fetchOutside(url, {
        method: "POST",
        headers: { "content-type": "application/json", [TOKEN_HEADER]: token, "idempotency-key": opts.idempotencyKey },
        body: JSON.stringify({ type, payload: body }),
      });
      if (answer.refused) return { type: "AddressRefused", reason: answer.refused };
      if (answer.response.status >= 500) throw new Error(`webhook receiver answered ${answer.response.status}`);
      return { type: "Delivered", status: answer.response.status };
    },
  };
}
