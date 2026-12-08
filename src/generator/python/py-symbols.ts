// ---------------------------------------------------------------------------
// The python backend's importable symbols, as `ref()` markers (M-T9.84).
//
// Write a reference to any of these by interpolating it — `${PY.Decimal}(…)`
// — and the module's finalizer (`PyOutputMap` → `finalizePyModule`) spells it
// and derives its import.  Never write the bare spelling of a symbol listed
// here: that is the old hand-predicated shape this table retires.
// ---------------------------------------------------------------------------

import { snake } from "../../util/naming.js";
import { pyModule, pyRef } from "../_imports/python.js";
import { ref } from "../_imports/symbol.js";
import { authModule, PYM, vIds, vVo } from "./layout.js";

const mod = (m: string, alias?: string): string => ref(pyModule(m, alias));

/** Stdlib + third-party + fixed first-party symbols. */
export const PY = {
  // stdlib — modules used qualified
  re: mod("re"),
  math: mod("math"),
  calendar: mod("calendar"),
  json: mod("json"),
  uuid: mod("uuid"),
  // stdlib — members
  Decimal: pyRef("decimal", "Decimal"),
  datetime: pyRef("datetime", "datetime"),
  UTC: pyRef("datetime", "UTC"),
  timedelta: pyRef("datetime", "timedelta"),
  cast: pyRef("typing", "cast"),
  Any: pyRef("typing", "Any"),
  ClassVar: pyRef("typing", "ClassVar"),
  Never: pyRef("typing", "Never"),
  Protocol: pyRef("typing", "Protocol"),
  dataclass: pyRef("dataclasses", "dataclass"),
  StrEnum: pyRef("enum", "StrEnum"),
  // first-party, fixed
  FileRef: pyRef(PYM.fileRef, "FileRef"),
  system_principal: pyRef(authModule("user"), "system_principal"),
  current_event_origin: pyRef(authModule("user"), "current_event_origin"),
  event_origin_frame: pyRef(authModule("user"), "event_origin_frame"),
  row_tenant_frame: pyRef(authModule("user"), "row_tenant_frame"),
  DomainError: pyRef(PYM.errors, "DomainError"),
  check_int: pyRef(PYM.errors, "check_int"),
  ForbiddenError: pyRef(PYM.errors, "ForbiddenError"),
  AggregateNotFoundError: pyRef(PYM.errors, "AggregateNotFoundError"),
  DisallowedError: pyRef(PYM.errors, "DisallowedError"),
  ValueObjectInvariantError: pyRef(PYM.errors, "ValueObjectInvariantError"),
  log: pyRef(PYM.obsLog, "log"),
} as const;

/** `<Name>Id` — the NewType for an id target, imported from the context
 *  declaring `target` (the kernel for a brand of a context hosted elsewhere). */
export const pyIdType = (target: string): string => pyRef(vIds(target), `${target}Id`);

/** `new_<snake>_id` — an id factory. */
export const pyNewId = (target: string): string => pyRef(vIds(target), `new_${snake(target)}_id`);

/** `<Name>` — an enum / value-object class, imported from where the layout
 *  files it. */
export const pyVoOrEnum = (name: string): string => pyRef(vVo(name), name);
