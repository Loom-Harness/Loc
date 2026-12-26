// The ways a hand-written body reads a crate.
import type { LoadedCrate } from "./crate.gates";
import type { CrateId } from "./ids";
import type { HandedCrateRepository } from "./repository-ports";

export async function readCrate(
  crates: HandedCrateRepository,
  { id, label, how }: { id: CrateId; label: string; how: string },
): Promise<LoadedCrate> {
  const found = {
    getById: async () => [await crates.getById(id)],
    findById: async () => [await crates.findById(id)],
    findManyByIds: () => crates.findManyByIds([id]),
    all: async () => (await crates.all(1, 200, "", "")).items,
    ignoring: () => crates.findLabelledIgnoringTenantOwned(label),
  }[how]!;
  const crate = (await found()).find((c) => c?.id === id);
  // Not the 404 of a refused row: the case has to see the row it is refused.
  if (!crate) throw new Error(`${how} did not read the crate`);
  return crate;
}
