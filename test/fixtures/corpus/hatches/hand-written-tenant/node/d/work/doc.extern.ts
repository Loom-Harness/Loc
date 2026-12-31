// Hand-written body the corpus ships for the node behavioural leg: it names another tenant
// for its row, in the operation (the save refuses it) or while the save runs (the event
// goes to the row's tenant all the same).
import { DocBase } from "./doc.base";
import * as Ids from "./ids";

const ID = /^[0-9a-f-]{36}$/;

export class Doc extends DocBase {
  #to: Ids.OrgId | undefined;
  #how = "";
  #saving = false;

  protected override tellExtern(to: string, how: string): void {
    if (ID.test(to)) this.#to = Ids.OrgId(to);
    this.#how = how;
    if (this.#to && how === "set") {
      this._tenant = this.#to;
      this._text = "theirs";
    }
    this._raiseEvent({ type: "Told", text: this._text });
  }

  override pullEvents() {
    this.#saving = true;
    if (this.#to && this.#how === "late") this._tenant = this.#to;
    return super.pullEvents();
  }

  override get tenant(): Ids.OrgId {
    return this.#saving && this.#to && this.#how === "says" ? this.#to : this._tenant;
  }
}
