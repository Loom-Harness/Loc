// The send-fault switch behind `fail send <Record>` in a `test e2e` body.  Each
// workflow send of a record asks here first.  Only the test hook, served under
// the test reset's opt-in, ever adds a record, so a production process never
// fails a send through it.
const failing = new Set<string>();

export function failSends(records: readonly string[]): void {
  for (const record of records) failing.add(record);
}

export function clearSendFaults(): void {
  failing.clear();
}

/** A send the test made fail. */
class FailedByTest extends Error {
  override readonly name = "FailedByTest";
}

export function checkSend(record: string): void {
  if (failing.has(record)) throw new FailedByTest(`send ${record} failed by the test (fail send)`);
}
