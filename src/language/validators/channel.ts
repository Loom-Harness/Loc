// Channel + channelSource validation (channels.md, M-T4.4).
//
// The checks, mirroring the dataSource matrix validator:
//
//   - `loom.channel-retention-missing` — every channel states its `retention:`;
//     there is no default, so adding a channel never silently turns an
//     event's durable listeners at-most-once (docs/channels.md).
//   - `loom.channel-key-missing-field` — a channel's `key:` must name a field
//     that exists on *every* carried event; otherwise the broker can't form a
//     stable partition/ordering key.
//   - `loom.channelsource-transport-invalid` — the bound storage type is
//     not a channel transport at all: the broker line-up is
//     redis/rabbitmq/kafka (plus the in-process inMemory), so every
//     non-messaging type lands here.
//   - `loom.channelsource-incompatible` — the storage type is a transport,
//     but can't realise the channel's `delivery` x `retention` profile (the
//     transport compatibility matrix).
//   - `loom.channelsource-not-yet-shipped` — the storage type is a COMPATIBLE
//     transport, but no shipped broker driver provisions this delivery x
//     retention combo yet (`SHIPPED_COMBOS` is narrower than the compat matrix,
//     e.g. redis ships broadcast/ephemeral but not queue/ephemeral). Without
//     this gate the generator silently skips the unshipped combo and falls back
//     to the in-process dispatcher, breaking the delivery guarantee.
//
// All are AST-level checks (no IR needed) — the references resolve at parse
// time, so the diagnostics land on a fresh `.ddd` edit.  The cross-file
// deployable-wiring checks live in `ir/validate/checks/system-checks.ts`.

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import {
  CHANNEL_COMPATIBILITY,
  CHANNEL_TRANSPORT_TYPES,
  SHIPPED_COMBOS,
} from "../../util/channels.js";
import { isChannel, isChannelSource, type Model } from "../generated/ast.js";
import { modelContents } from "./model-contents.js";

export function checkChannels(model: Model, accept: ValidationAcceptor): void {
  const channels = [...modelContents(model)].filter(isChannel);

  // 1. retention is required: it decides whether the carried events' server-side
  //    listeners are durable, so it is never implied.
  for (const ch of channels) {
    if (ch.retention !== undefined) continue;
    accept("error", diagMessage("loom.channel-retention-missing", { name: ch.name }), {
      node: ch,
      property: "name",
      code: "loom.channel-retention-missing",
    });
  }

  // A `work` record goes to one consumer and a broadcast to every one, so no
  // transport can keep both promises.
  for (const ch of channels) {
    if ((ch.delivery ?? "broadcast") !== "broadcast" || ch.retention !== "work") continue;
    accept(
      "error",
      diagMessage("loom.channel-pair-invalid", {
        name: ch.name,
        implied: ch.delivery === undefined,
      }),
      { node: ch, property: "retention", code: "loom.channel-pair-invalid" },
    );
  }

  // 2. key field must exist on every carried event.
  for (const ch of channels) {
    if (!ch.key) continue;
    for (const ref of ch.carries) {
      const ev = ref.ref;
      if (!ev) continue; // unresolved ref — the linker already reports it
      const has = ev.fields.some((f) => f.name === ch.key);
      if (!has) {
        accept(
          "error",
          diagMessage("loom.channel-key-missing-field", {
            name: ch.name,
            key: ch.key,
            evName: ev.name,
          }),
          { node: ch, property: "key", code: "loom.channel-key-missing-field" },
        );
      }
    }
  }

  // 3. channelSource: delivery x retention must be compatible with the storage type.
  const sources = [...modelContents(model)].filter(isChannelSource);
  for (const cs of sources) {
    const ch = cs.channel?.ref;
    const storageType = cs.use?.ref?.type;
    // Unresolved — the linker reports it; no retention — check 1 reports it.
    if (!ch || !storageType || ch.retention === undefined) continue;
    const delivery = ch.delivery ?? "broadcast";
    const retention = ch.retention;
    const ok = CHANNEL_COMPATIBILITY[`${delivery}/${retention}`];
    if (!CHANNEL_TRANSPORT_TYPES.has(storageType)) {
      accept(
        "error",
        diagMessage("loom.channelsource-transport-invalid", {
          name: cs.name,
          chName: ch.name,
          refName: cs.use?.ref?.name,
          storageType,
          ok: ok ? ` for ${delivery}/${retention}` : "",
          ok2: [...(ok ?? CHANNEL_TRANSPORT_TYPES)].join(", "),
        }),
        { node: cs, property: "use", code: "loom.channelsource-transport-invalid" },
      );
    } else if (ok && !ok.has(storageType)) {
      accept(
        "error",
        diagMessage("loom.channelsource-incompatible", {
          name: cs.name,
          chName: ch.name,
          delivery,
          retention,
          refName: cs.use?.ref?.name,
          storageType,
          ok: [...ok].join(", "),
        }),
        { node: cs, property: "use", code: "loom.channelsource-incompatible" },
      );
    } else if (
      // The type-level compatibility check above passed, but the SHIPPED broker
      // drivers realise a NARROWER set of combos than the compat matrix allows
      // (e.g. redis is compatible with queue/ephemeral but only ships
      // broadcast/ephemeral).  Without this gate a compatible-but-unshipped
      // binding parses clean, then the generator silently `continue`s on the
      // unshipped combo (`SHIPPED_COMBOS` in `bindings.ts`) → no driver → silent
      // fallback to the in-process dispatcher, breaking the delivery guarantee.
      // `inMemory` is the in-process transport (no broker driver / SHIPPED_COMBOS
      // key), so it is exempt.
      storageType !== "inMemory" &&
      !SHIPPED_COMBOS[storageType]?.has(`${delivery}/${retention}`)
    ) {
      const shipped = [...(SHIPPED_COMBOS[storageType] ?? [])];
      const alternatives = Object.entries(SHIPPED_COMBOS)
        .filter(([t, combos]) => t !== storageType && combos.has(`${delivery}/${retention}`))
        .map(([t]) => t);
      accept(
        "error",
        diagMessage("loom.channelsource-not-yet-shipped", {
          name: cs.name,
          chName: ch.name,
          delivery,
          retention,
          refName: cs.use?.ref?.name,
          storageType,
          length: alternatives.length ? ` Use ${alternatives.join(" or ")} instead,` : "",
          length2: shipped.length ? shipped.join(", ") : "none",
        }),
        { node: cs, property: "use", code: "loom.channelsource-not-yet-shipped" },
      );
    }
  }
}
