import type { EventIR } from "../../../ir/types/loom-ir.js";
import { upperFirst } from "../../../util/naming.js";
import { ROLE_ROOT } from "../layout.js";
import { renderCsType } from "../render-expr.js";

// One sealed record per event, plus the empty IDomainEvent marker
// interface.  Field list maps to record-positional parameters in
// PascalCase.

export function renderEvent(e: EventIR, ns: string): string {
  const params = e.fields.map((f) => `${renderCsType(f.type)} ${upperFirst(f.name)}`).join(", ");
  return `// Auto-generated.
using System;
using ${ns}.${ROLE_ROOT.Domain}.Ids;
using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;
using ${ns}.${ROLE_ROOT.Domain}.Enums;

namespace ${ns}.${ROLE_ROOT.Domain}.Events;

public sealed record ${e.name}(${params}) : IDomainEvent;
`;
}

export function renderIDomainEvent(ns: string, hasSubscriptions = false): string {
  // When the deployable has channel-routed subscriptions, domain events are
  // Mediator notifications so the in-process dispatcher can publish them to
  // the reactor / starter `INotificationHandler<T>`s.  Otherwise it stays a
  // plain marker (byte-identical for non-dispatch projects).
  if (hasSubscriptions) {
    return `// Auto-generated.
using Mediator;

namespace ${ns}.${ROLE_ROOT.Domain}.Events;

public interface IDomainEvent : INotification { }
`;
  }
  return `// Auto-generated.
namespace ${ns}.${ROLE_ROOT.Domain}.Events;

public interface IDomainEvent { }
`;
}
