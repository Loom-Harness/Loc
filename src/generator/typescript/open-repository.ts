// How generated node code opens a repository.  Every emitter writes it through
// here, so what a repository is opened with changes in one place
// (`test/system/open-repository-census.test.ts`).

/** Open `repository` (its class, as the file spells it) over `handle`, raising its
 *  events through `dispatcher`; all three are expressions in the emitted code. */
export function openRepository(repository: string, handle: string, dispatcher: string): string {
  return `new ${repository}(${handle}, ${dispatcher})`;
}
