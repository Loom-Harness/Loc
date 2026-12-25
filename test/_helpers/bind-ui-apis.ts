// The api bindings of a model a test puts together.
//
// A deployable binds exactly the apis its ui names (`ui: Web { SalesApi: api }`),
// so a template that fills a page body in per case cannot spell the clause: one
// case names an api, the next names none.  `bindUiApis` writes it on the
// finished text.  A test about the binding itself spells its own.

export { bindUiApis } from "../../scripts/codemod-ui-api-binding.mjs";
