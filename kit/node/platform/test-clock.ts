// The test clock: the one clock of this process, which the e2e suite moves
// with `advance`.  It replaces the global `Date`, so every read of the time
// (domain `now()`, stamps, expiry, timer periods) moves with it, hand-written
// code included.  Installed only when the test reset is enabled, so a
// production process never has a way to move time.  Token expiry is checked
// against `realNow()`: advancing must not sign the caller out.
const RealDate = Date;
let offsetMs = 0;
let installed = false;

type AdvanceListener = (from: number, to: number) => Promise<void>;
const listeners = new Set<AdvanceListener>();

const virtualNow = (): number => RealDate.now() + offsetMs;

/** The wall clock, unaffected by `advanceTestClock`. */
export function realNow(): Date {
  return new RealDate();
}

export function installTestClock(): void {
  if (installed) return;
  installed = true;
  globalThis.Date = new Proxy(RealDate, {
    construct: (target, args, newTarget) =>
      Reflect.construct(target, args.length === 0 ? [virtualNow()] : args, newTarget),
    apply: () => new RealDate(virtualNow()).toString(),
    get: (target, property, receiver) =>
      property === "now" ? virtualNow : Reflect.get(target, property, receiver),
  });
}

/** Run `listener` after each advance, with the clock's reading before and
 *  after it.  Returns the function that removes it. */
export function onClockAdvance(listener: AdvanceListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Move the clock forward and run what became due. */
export async function advanceTestClock(ms: number): Promise<void> {
  const from = virtualNow();
  offsetMs += ms;
  const to = virtualNow();
  for (const listener of listeners) await listener(from, to);
}

/** Put the clock back on the wall clock; true when it had been moved. */
export function resetTestClock(): boolean {
  const moved = offsetMs !== 0;
  offsetMs = 0;
  return moved;
}
