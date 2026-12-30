// Hand-written body the corpus ships for the node behavioural leg: it sets the tenant of
// its row, which the save refuses.
import { DocBase } from "./doc.base";
import * as Ids from "./ids";

export class Doc extends DocBase {
  protected override tellExtern(to: string): void {
    if (/^[0-9a-f-]{36}$/.test(to)) {
      this._tenant = Ids.OrgId(to);
      this._text = "theirs";
    }
    this._raiseEvent({ type: "Told", text: this._text });
  }
}
