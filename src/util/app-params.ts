// The query parameters a generated app's own pages read, each with what it is for.  A
// state a page keeps in its address (`state persist: url { … }`) takes another name.

import { LINK_TENANT_PARAM } from "./principal.js";
import { RETURN_TO_PARAM, SIGN_IN_FAILED_PARAM } from "./return-to.js";

export const APP_PARAMS: ReadonlyMap<string, string> = new Map([
  ["lang", "the language of the app"],
  [LINK_TENANT_PARAM, "the organization of a link"],
  [RETURN_TO_PARAM, "the way back from sign-in"],
  [SIGN_IN_FAILED_PARAM, "a failed sign-in"],
]);
