// Hand-written body the corpus ships for the node behavioural leg.  `tsc` refuses the shared
// event (`@ts-expect-error` fails the build where it compiles), and at run time it throws.
import { MemoBase } from "./memo.base";

export class Memo extends MemoBase {
  protected override tellExtern(how: string): void {
    this._text = "told";
    if (how === "shared") {
      // @ts-expect-error an operation of a tenant's aggregate raises no shared event
      this._raiseEvent({ type: "Announced", text: this._text });
    } else if (how === "buffered") {
      // `private` admits this spelling; the save checks what it takes off the aggregate.
      this["_events"].push({ type: "Announced", text: this._text });
    } else this._raiseEvent({ type: "Told", text: this._text });
  }

  // The save reads the events raised, not this.
  override pullEvents() {
    return [...super.pullEvents(), { type: "Announced" as const, text: this._text }];
  }
}
