// The send-fault switch behind `fail send <Record>` in a `test e2e` body.  Each
// workflow send of a record asks here first.  Only the test hook, served under
// the test reset's opt-in, ever adds a record, so a production process never
// fails a send through it.
import { state } from "~/platform/obs/stated";

const failing = new Set<string>();

export function failSends(records: readonly string[]): void {
  for (const record of records) failing.add(record);
}

export function clearSendFaults(): void {
  failing.clear();
}

export function checkSend(record: string): void {
  if (failing.has(record)) throw state(new Error(`send ${record} failed by the test (fail send)`));
}
