// This file is yours: it is written only when it is missing, and
// regeneration never overwrites it, so your implementation survives.
// Replace each `throw` with the operation's real domain logic.
import { InvoiceBase } from "./invoice.base";
export { InvoiceLine } from "./invoice.base";
import type { User } from "../platform/auth/user-types";

/**
 * Invoice — the concrete aggregate.  The machinery is generated in
 * `invoice.base.ts` (regenerated each run) and leaves each `extern` operation's
 * hand-written body to you here.  Every `*Extern` method is the body of an
 * `operation … extern`: mutate `this._<field>` directly and call
 * `this._raiseEvent(...)` to emit; the framework runs the operation's
 * preconditions before and re-asserts invariants after.
 */
export class Invoice extends InvoiceBase {
  // An ISO 11649 creditor reference: "RF", two check digits, then our number.
  protected override issueExtern(day: string, _currentUser: User): void {
    const body = String(this._id).replace(/-/g, "").slice(-12).toUpperCase();
    const digits = `${body}RF00`.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
    const check = 98n - (BigInt(digits) % 97n);
    this._reference = `RF${String(check).padStart(2, "0")}${body}`;
    this._issuedOn = day;
    this._status = "issued";
    this._raiseEvent({ type: "InvoiceIssued", invoice: this._id });
  }
}
