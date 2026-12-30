// Hand-written body the corpus ships for the node behavioural leg.  `tsc` refuses the shared
// event (`@ts-expect-error` fails the build where it compiles), and at run time it throws.
import { MemoBase } from "./memo.base";

export class Memo extends MemoBase {
  protected override tellExtern(own: boolean): void {
    this._text = "told";
    if (own) this._raiseEvent({ type: "Told", text: this._text });
    else {
      // @ts-expect-error an operation of a tenant's aggregate raises no shared event
      this._raiseEvent({ type: "Announced", text: this._text });
    }
  }
}
