import { channelTransportStorageNames } from "../ir/plan/channel-bindings.js";
import type { DeclaredSystemIR } from "../ir/types/loom-ir.js";

// ---------------------------------------------------------------------------
// `contracts/asyncapi.yaml` — a derived AsyncAPI 3.0 view of the system's
// `channel` declarations (channels.md).  Realises the
// bounded-context-model's "events as channels" placeholder: one AsyncAPI
// channel object per `channel`, its carried events as messages, the
// `delivery`/`retention`/`key` knobs and the `channelSource` binding under
// `x-messaging`.
//
// Like every other derived artifact (`mermaid.ts`, `resources.ts`, …) this is a derived view, not a contract — no DSL
// keyword controls it.  It exists for diff-based contract-change detection:
// a reviewer sees a channel's events or delivery profile change in the PR
// diff without crawling individual declarations.
// ---------------------------------------------------------------------------

const yamlStr = (s: string): string => JSON.stringify(s); // safe double-quoted scalar

export function renderAsyncApi(sys: DeclaredSystemIR): string {
  const out: string[] = [];
  out.push("asyncapi: 3.0.0");
  out.push("info:");
  out.push(`  title: ${yamlStr(`${sys.name} channels`)}`);
  out.push("  version: 0.0.0");

  // channelSource bindings, indexed by channel name (bare names).
  const bindingByChannel = new Map<string, string>();
  for (const cs of sys.channelSources) {
    if (cs.channelName) bindingByChannel.set(cs.channelName, cs.storageName);
  }
  // Deployables wiring each channel's binding via `channels:`.
  const wiredByChannel = new Map<string, string[]>();
  for (const dep of sys.deployables ?? []) {
    for (const csName of dep.channelSourceNames ?? []) {
      const cs = sys.channelSources.find((c) => c.name === csName);
      if (!cs) continue;
      const list = wiredByChannel.get(cs.channelName) ?? [];
      list.push(dep.name);
      wiredByChannel.set(cs.channelName, list);
    }
  }

  const storageType = new Map(sys.storages.map((s) => [s.name, s.type] as const));
  const provisioned = channelTransportStorageNames(sys);

  const contexts = sys.subdomains.flatMap((s) => s.contexts);
  const channelEntries = contexts.flatMap((ctx) =>
    ctx.channels.map((ch) => ({ ctx: ctx.name, ch })),
  );

  // Workflow `on(e: Event) [by …]` reactors surface as AsyncAPI `receive`
  // operations (workflow-and-applier.md A2).  A reviewer sees "this workflow
  // now reacts to PaymentReceived" in the PR diff.  Gated on existence so a
  // channel-only system's output stays byte-identical.
  const subscriptionEntries = contexts.flatMap((ctx) =>
    (ctx.workflows ?? []).flatMap((wf) =>
      (wf.subscriptions ?? []).map((sub) => ({ ctx: ctx.name, wf: wf.name, sub })),
    ),
  );

  if (channelEntries.length === 0 && subscriptionEntries.length === 0) {
    out.push("channels: {}");
    return `${out.join("\n")}\n`;
  }

  out.push(channelEntries.length === 0 ? "channels: {}" : "channels:");
  for (const { ctx, ch } of channelEntries) {
    const address = `${ctx}.${ch.name}`;
    out.push(`  ${yamlStr(address)}:`);
    out.push(`    address: ${yamlStr(address)}`);
    if (ch.carries.length > 0) {
      out.push("    messages:");
      for (const ev of ch.carries) {
        out.push(`      ${yamlStr(ev)}:`);
        out.push(`        name: ${yamlStr(ev)}`);
      }
    } else {
      out.push("    messages: {}");
    }
    out.push("    x-messaging:");
    out.push(`      delivery: ${ch.delivery}`);
    out.push(`      retention: ${ch.retention}`);
    if (ch.key) out.push(`      key: ${yamlStr(ch.key)}`);
    const storage = bindingByChannel.get(ch.name);
    const wired = wiredByChannel.get(ch.name) ?? [];
    out.push(`      transport: ${storage ? yamlStr(storage) : "in-process"}`);
    // A broker runs in the compose stack once a deployable lists the binding
    // in `channels:`; until then the binding is a declaration only.  An
    // `inMemory` storage has no service to run.
    if (storage && storageType.get(storage) !== "inMemory") {
      const live = wired.length > 0 && provisioned.has(storage);
      out.push(`      transportStatus: ${live ? "provisioned" : '"declared, not provisioned"'}`);
    }
    // Deployables that wire the binding via `channels:` — a
    // reviewer sees who joins/leaves a channel's transport in the PR diff.
    if (wired.length > 0) {
      out.push(`      wiredBy: [${wired.map(yamlStr).join(", ")}]`);
    }
  }

  if (subscriptionEntries.length > 0) {
    out.push("operations:");
    for (const { ctx, wf, sub } of subscriptionEntries) {
      const opName = `${ctx}.${wf}.on.${sub.event}`;
      out.push(`  ${yamlStr(opName)}:`);
      out.push("    action: receive");
      out.push("    x-messaging:");
      out.push(`      workflow: ${yamlStr(`${ctx}.${wf}`)}`);
      out.push(`      event: ${yamlStr(sub.event)}`);
      if (sub.correlation) out.push("      correlated: true");
    }
  }
  return `${out.join("\n")}\n`;
}
