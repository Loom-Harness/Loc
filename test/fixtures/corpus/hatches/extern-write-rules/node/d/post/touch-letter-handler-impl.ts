// Hand-written body the corpus ships for the node behavioural leg.
import { relabelLetter } from "./letter.gates";
import type { TouchLetterCtx, TouchLetterRequest, TouchLetterResult } from "./touch-letter-handler-contract";

export async function touchLetterImpl({ id, how }: TouchLetterRequest, ctx: TouchLetterCtx): Promise<TouchLetterResult> {
  const { letters } = ctx.repositories;
  const read = {
    getById: async () => [await letters.getById(id)],
    findById: async () => [await letters.findById(id)],
    findManyByIds: () => letters.findManyByIds([id]),
    all: () => letters.findAll(),
  }[how]!;
  const letter = (await read()).find((l) => l?.id === id);
  if (!letter) throw new Error(`${how} did not read the letter`);
  await letters.save(await relabelLetter(ctx.work, letter));
  return 1;
}
