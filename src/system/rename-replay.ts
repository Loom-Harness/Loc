// Where the values of an aggregate end up when its declared renames run.
//
//   migration "m" { Job.a -> b  Job.b -> c }     a's value is in b, b's in c
//   migration "m" { Job.a -> b  Job.b -> a }     the two trade names
//   migration "m" { Job.x -> y  Job.y -> z }     with no y stored: x's value is in z
//
// The steps of one block happen at once: a step moves the value stored under its old name
// when the block starts.  One whose old name is empty then takes on the value another step
// of the block has just brought there.  Blocks run in declaration order.

export interface RenameStep {
  readonly block: string;
  readonly from: string;
  readonly to: string;
}

export interface Replay<S extends RenameStep> {
  /** For each step that moves a value: the names it goes through from there on. */
  readonly paths: ReadonlyMap<S, readonly string[]>;
  /** A step whose new name still holds another value when it runs. */
  readonly taken?: S;
  /** Values that end up under each other's names, as the names they start from. */
  readonly circles: readonly (readonly string[])[];
}

interface Value {
  readonly origin: string;
  at: string;
  readonly moves: { step: RenameStep; to: string }[];
}

export function replayRenames<S extends RenameStep>(
  steps: readonly S[],
  stored: (name: string) => boolean,
): Replay<S> {
  const values: Value[] = [...new Set(steps.flatMap((s) => [s.from, s.to]))]
    .filter(stored)
    .map((name) => ({ origin: name, at: name, moves: [] }));
  const at = (name: string): Value | undefined => values.find((v) => v.at === name);
  const move = (v: Value, step: S): boolean => {
    const free = values.every((o) => o === v || o.at !== step.to);
    v.at = step.to;
    v.moves.push({ step, to: step.to });
    return free;
  };
  const done = (taken?: S): Replay<S> => ({
    paths: new Map(
      values.flatMap((v) =>
        v.moves.map((m, i) => [m.step as S, v.moves.slice(i).map((n) => n.to)] as const),
      ),
    ),
    ...(taken ? { taken } : {}),
    circles: taken ? [] : circlesOf(values),
  });

  for (let i = 0; i < steps.length; ) {
    const block = steps.slice(i).findIndex((s) => s.block !== steps[i]!.block);
    const own = steps.slice(i, block < 0 ? undefined : i + block);
    i += own.length;
    const first = own.flatMap((step) => {
      const v = at(step.from);
      return v ? [{ step, v }] : [];
    });
    for (const { step, v } of first) move(v, step);
    const clash = first.find(({ step, v }) => values.some((o) => o !== v && o.at === step.to));
    if (clash) return done(clash.step);
    for (const step of own) {
      if (first.some((f) => f.step === step)) continue;
      const v = at(step.from);
      if (v && !move(v, step)) return done(step);
    }
  }
  return done();
}

function circlesOf(values: readonly Value[]): string[][] {
  const seen = new Set<string>();
  const out: string[][] = [];
  for (const start of values) {
    const round: string[] = [];
    let v: Value | undefined = start;
    while (v && !seen.has(v.origin)) {
      seen.add(v.origin);
      round.push(v.origin);
      v = values.find((o) => o.origin === v!.at);
    }
    if (round.length > 1 && v === start) out.push(round);
  }
  return out;
}
