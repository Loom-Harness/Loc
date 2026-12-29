// Hand-written body the corpus ships for the node legs.  A row's parts are the classes
// themselves: `tsc` refuses each change of one (`@ts-expect-error` fails the build where
// one compiles), and past the compiler the class offers no name to change it by.
import type {
  MeddleDocCtx,
  MeddleDocRequest,
  MeddleDocResult,
} from "./meddle-doc-handler-contract";

export async function meddleDocImpl(request: MeddleDocRequest, ctx: MeddleDocCtx): Promise<MeddleDocResult> {
  const row = await ctx.repositories.docRepository.getById(request.doc);
  const line = row.lines[0]!;
  if (request.doc === undefined) {
    // @ts-expect-error a part has no method that changes it
    line.assign$({ qty: 7 });
    // @ts-expect-error nor does a part inside it
    line.marks[0]!.assign$({ label: "x" });
    // @ts-expect-error nor may its field be set
    line.qty = 7;
  }
  // Every method a caller could name, past the compiler.
  const before = line.qty;
  const open = line as unknown as Record<string, ((change: { qty: number }) => void) | undefined>;
  for (const name of ["assign", "assign$", "copy$", "settle$"]) open[name]?.({ qty: 7 });
  return line.qty === before ? "unchanged" : "changed";
}
