// Command rows: how a `send` to another deployable is delivered.
//
// A workflow `send` whose record's context another deployable hosts
// (`sendDelivery` → `outbox`, reason `other-deployable`) does not run the
// handler: it writes ONE command row into the sender's `_outbox`, in the
// transaction the send belongs to, and returns.  The row is one message to one
// destination, like an event's delivery row: its destination is the broker
// binding of the channel that carries the record (`carries: <Record>`, row
// 194), and the relay publishes it there with the one pick / retry / park rule
// (`delivery.ts`).  The deployable that hosts the handler reads the binding,
// claims the message id in its `_inbox` under the handler's consumer key
// (`commandConsumerKey`) and runs the handler, in one transaction, as the
// system principal of the sender's origin — so a redelivered command runs
// once.  Such a send is fire-and-forget (row 351): it returns nothing, and a
// command the broker gives up on goes to the broker's dead letters.
//
// Every backend renders these answers; none decides which sends become rows,
// which binding carries a record, or which commands a deployable receives
// (`test/system/delivery-plan-census.test.ts`, rule `command`).

import type {
  BoundedContextIR,
  DeployableIR,
  SystemIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { type BrokerBinding, brokerChannelBindings } from "./channel-bindings.js";
import { type SendIR, sendDelivery, sendsIn } from "./workflow-steps.js";

/** True for a binding whose channel keeps what it carries until a consumer
 *  takes it (`retention: log | work`): the only kind a command rides. */
function durableBinding(b: Pick<BrokerBinding, "retention">): boolean {
  return b.retention === "log" || b.retention === "work";
}

/** The binding of `deployable` a send of `context.record` rides: a durable
 *  binding the deployable lists whose channel, declared in `context`, carries
 *  the record.  The first by declaration when several do. */
function commandBinding(
  deployable: DeployableIR,
  sys: SystemIR,
  context: string,
  record: string,
): BrokerBinding | undefined {
  return brokerChannelBindings(deployable, sys).find(
    (b) => b.contextName === context && b.commands.includes(record) && durableBinding(b),
  );
}

/** The row an outbox send writes: one message to the binding that carries
 *  its record. */
export interface CommandRow {
  readonly kind: "command";
  /** The broker address of the binding: the row's destination. */
  readonly destination: string;
  readonly context: string;
  readonly record: string;
  readonly binding: BrokerBinding;
}

/** The command row `send`, sent from a workflow of `sender` hosted by
 *  `deployable`, writes; undefined for a send delivered now, and for one no
 *  listed durable binding carries (`loom.workflow-send-no-channel`). */
export function commandRow(
  send: SendIR,
  sender: BoundedContextIR,
  deployable: DeployableIR,
  sys: SystemIR,
): CommandRow | undefined {
  const delivery = sendDelivery(send, sender, deployable, sys);
  if (delivery.kind !== "outbox" || delivery.reason !== "other-deployable") return undefined;
  const binding = commandBinding(deployable, sys, send.context, send.record);
  if (binding === undefined) return undefined;
  return {
    kind: "command",
    destination: binding.address,
    context: send.context,
    record: send.record,
    binding,
  };
}

/** Every body of a workflow that may send: its `create`s and its `on`
 *  handlers. */
export function workflowBodies(wf: WorkflowIR): readonly (readonly WorkflowStmtIR[])[] {
  return [...wf.creates.map((c) => c.statements), ...wf.subscriptions.map((s) => s.statements)];
}

/** The command rows the workflows of `ctx` write from `deployable`, by send
 *  statement. */
export function commandRowsOf(
  ctx: BoundedContextIR,
  deployable: DeployableIR,
  sys: SystemIR,
): Map<SendIR, CommandRow> {
  const out = new Map<SendIR, CommandRow>();
  for (const wf of ctx.workflows)
    for (const body of workflowBodies(wf))
      for (const send of sendsIn(body)) {
        const row = commandRow(send, ctx, deployable, sys);
        if (row) out.set(send, row);
      }
  return out;
}

/** A command `deployable` receives off a binding it lists: the record, its
 *  context (hosted here, where its handler is) and the binding. */
export interface CommandReceipt {
  readonly context: string;
  readonly record: string;
  readonly binding: BrokerBinding;
}

/** The commands `deployable` receives: every record a durable binding it
 *  lists carries, for a context it hosts.  One receipt per record (the first
 *  binding by declaration). */
export function commandReceipts(deployable: DeployableIR, sys: SystemIR): CommandReceipt[] {
  const out: CommandReceipt[] = [];
  const seen = new Set<string>();
  for (const b of brokerChannelBindings(deployable, sys)) {
    if (!durableBinding(b) || !deployable.contextNames.includes(b.contextName)) continue;
    for (const record of b.commands) {
      const key = `${b.contextName}.${record}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ context: b.contextName, record, binding: b });
    }
  }
  return out;
}

/** The deployables hosting `ctx`. */
function hostsOf(ctx: BoundedContextIR, sys: SystemIR): DeployableIR[] {
  return sys.deployables.filter((d) => d.contextNames.includes(ctx.name));
}

/** True when a workflow of `ctx` writes a command row on some deployable
 *  hosting it: that deployable's chain then holds `_outbox`. */
export function contextSendsCommands(ctx: BoundedContextIR, sys: SystemIR | undefined): boolean {
  if (!sys) return false;
  return hostsOf(ctx, sys).some((d) => commandRowsOf(ctx, d, sys).size > 0);
}

/** True when some deployable hosting `ctx` receives a command of `ctx` off a
 *  binding: that deployable's chain then holds `_inbox`. */
export function contextReceivesCommands(ctx: BoundedContextIR, sys: SystemIR | undefined): boolean {
  if (!sys) return false;
  return hostsOf(ctx, sys).some((d) => commandReceipts(d, sys).some((r) => r.context === ctx.name));
}
