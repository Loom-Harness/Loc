// `src/lib/timeline.tsx` — the History section of a detail page: who ran which
// operation, when, and what it changed.  Emitted when a page renders it.

export const REACT_TIMELINE_PATH = "src/lib/timeline.tsx";

export const TIMELINE_MARKER = "<Timeline ";

export const REACT_TIMELINE = `// Auto-generated.  Do not edit by hand.
import type { ReactNode } from "react";
import { DateTimeValue, EmptyValue, IdValue, isEmpty, MoneyValue } from "./format";
import { RefLabel } from "./ref-label";

interface Entry {
  auditId: string;
  action: string;
  at: string;
  actor?: unknown;
  changes: readonly { field: string; before?: unknown; after?: unknown }[];
}

/** A member a change may name: its label, and how its value shows. */
export interface HistoryField {
  label: string;
  /** An amount, a day or a point in time, or a text that stands as written. */
  as?: "money" | "date" | "text";
  /** The path of the records it refers to. */
  refers?: string;
  /** The label of an enum's or a flag's value. */
  text?: (value: string) => string;
  /** The members of a record it holds, in the order the model declares them: a
   *  stored record has lost it. */
  members?: readonly string[];
}

/** \`repriceForSpring\` as \`Reprice For Spring\`. */
const words = (name: string): string =>
  name.replace(/([a-z\\d])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());

const UUID = /^[\\da-f]{8}(-[\\da-f]{4}){3}-[\\da-f]{12}$/i;

const isNothing = (value: unknown): boolean =>
  isEmpty(value) || (Array.isArray(value) && value.length === 0);

/** A value of no known kind, or a text (\`asWritten\`).  A record shows as its values
 *  without its id, a list as one line an item. */
function Plain({
  value,
  members = [],
  asWritten = false,
}: {
  value: unknown;
  members?: readonly string[];
  asWritten?: boolean;
}): ReactNode {
  if (isNothing(value)) return <EmptyValue />;
  if (Array.isArray(value)) {
    return value.map((item, i) => (
      <span key={i} className={value.length > 1 ? "block" : undefined}>
        <Plain value={item} members={members} asWritten={asWritten} />
      </span>
    ));
  }
  if (typeof value === "object" && value !== null) {
    const place = ([name]: [string, unknown]): number => (members.includes(name) ? members.indexOf(name) : members.length);
    const parts = Object.entries(value)
      .filter(([name, part]) => name !== "id" && !isNothing(part))
      .sort((a, b) => place(a) - place(b));
    return parts.map(([name, part], i) => (
      <span key={name}>
        {i > 0 ? ", " : null}
        <Plain value={part} />
      </span>
    ));
  }
  const text = String(value);
  if (asWritten) return text;
  if (typeof value === "string" && /^-?\\d+\\.\\d{4}$/.test(text)) return <MoneyValue value={text} />;
  if (/^\\d{4}-\\d{2}-\\d{2}(T[\\d:.]+(Z|[+-][\\d:]+))?$/.test(text)) return <DateTimeValue iso={text} />;
  return UUID.test(text) ? <IdValue id={text} /> : text;
}

function Value({ value, field }: { value: unknown; field: HistoryField | undefined }): ReactNode {
  // A \`provenanced\` field carries its lineage beside its value.
  const own = typeof value === "object" && value !== null && "value" in value ? value.value : value;
  if (isEmpty(own)) return <EmptyValue />;
  const text = String(own);
  if (field?.as === "money") return <MoneyValue value={text} />;
  if (field?.as === "date") return <DateTimeValue iso={text} />;
  if (field?.text) return field.text(text);
  if (field?.refers) {
    return (
      <RefLabel path={field.refers} id={text}>
        <IdValue id={text} />
      </RefLabel>
    );
  }
  return <Plain value={own} members={field?.members} asWritten={field?.as === "text"} />;
}

/** Who did it: by name where the entry has one, the reader by their own name, and
 *  anyone else by their id. */
function Actor({ actor, me }: { actor: unknown; me: Record<string, unknown> | null }): ReactNode {
  const who = (typeof actor === "object" && actor !== null ? actor : { id: actor }) as Record<string, unknown>;
  const own = me !== null && me.id === who.id ? me : {};
  const name = [who.name, who.email, own.name, own.email].find((part) => typeof part === "string" && part !== "");
  if (name !== undefined) return String(name);
  const id = String(who.id ?? "");
  return UUID.test(id) ? <IdValue id={id} /> : id;
}

/** What a command changed; nothing where it changed nothing a reader sees. */
function Changes({ changes, fields }: { changes: Entry["changes"]; fields: Record<string, HistoryField> }) {
  const shown = changes.filter((change) => change.field !== "display");
  if (shown.length === 0) return null;
  return (
    <dl className="app-timeline-changes flex flex-col gap-0.5">
      {shown.map((change) => (
        <div key={change.field} className="flex flex-wrap gap-x-2">
          <dt className="w-36 shrink-0 text-muted-foreground">{fields[change.field]?.label ?? words(change.field)}</dt>
          <dd className="min-w-0 flex-1 basis-36 break-words">
            {isNothing(change.before) ? null : (
              <>
                <Value value={change.before} field={fields[change.field]} />
                {" → "}
              </>
            )}
            <Value value={change.after} field={fields[change.field]} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** The entries of a record's history, oldest first. */
export function Timeline({
  entries,
  actions = {},
  fields = {},
  me = null,
  "data-testid": testid,
}: {
  entries: readonly Entry[];
  /** The label of each operation. */
  actions?: Record<string, string>;
  fields?: Record<string, HistoryField>;
  /** The signed-in user. */
  me?: Record<string, unknown> | null;
  "data-testid"?: string;
}) {
  return (
    <ol className="app-timeline flex flex-col divide-y text-sm leading-relaxed" data-testid={testid}>
      {entries.map((entry) => (
        <li key={entry.auditId} className="app-timeline-entry flex flex-col gap-1 py-3 first:pt-0 last:pb-0">
          <p>
            <span className="app-timeline-action font-medium">{actions[entry.action] ?? words(entry.action)}</span>
            {" · "}
            <time dateTime={entry.at} className="text-muted-foreground">
              <DateTimeValue iso={entry.at} />
            </time>
            {entry.actor != null ? (
              <>
                {" · "}
                <span className="app-timeline-actor text-muted-foreground">
                  <Actor actor={entry.actor} me={me} />
                </span>
              </>
            ) : null}
          </p>
          <Changes changes={entry.changes} fields={fields} />
        </li>
      ))}
    </ol>
  );
}
`;
