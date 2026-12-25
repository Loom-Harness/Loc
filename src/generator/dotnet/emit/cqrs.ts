import { plural } from "../../../util/naming.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { BCL_COLLIDING_TYPE_NAMES } from "../bcl-collision.js";
import { renameCsBindings, reservedLocal } from "../cs-names.js";
import { ROLE_ROOT } from "../layout.js";

// Mediator command/query records + their handler scaffolds.  Body is
// pre-rendered upstream — we just splice it into the handler.

const N = DOMAIN_NAMES.csharp;

/** `src` naming the handler's repository and the row it loads after its
 *  aggregate: `_wallets`, `wallet`.  A field of that name the handler also
 *  injects keeps the repository on `_repo`. */
function nameHandlerInstances(
  src: string,
  aggName: string,
  deps: readonly { readonly field: string }[],
): string {
  const collection = N.stem(plural(aggName));
  const words: Record<string, string> = {
    aggregate: reservedLocal(N.stem(aggName), "aggregate"),
  };
  if (!deps.some((d) => d.field === `_${collection}`)) {
    words._repo = `_${collection}`;
    words.repo = reservedLocal(collection, "repository");
  }
  return renameCsBindings(src, words);
}

export function renderCommand(args: {
  ns: string;
  aggName: string;
  commandName: string;
  commandParams: string;
  returnType?: string;
  /** Extra `using` namespaces — e.g. `Domain.<Plural>` so an exception-less
   *  command's `ICommand<DomainUnion>` result type resolves. */
  extraUsings?: string[];
}): string {
  const sig = args.returnType ? `ICommand<${args.returnType}>` : "ICommand";
  const extra = (args.extraUsings ?? []).map((u) => `using ${u};\n`).join("");
  // `Domain.Common` joins the fixed preamble for the same reason the request /
  // response records already carry it: a command parameter can be typed by a
  // shared domain primitive that lives there rather than in ValueObjects — a
  // `File` field renders `FileRef`, which is declared in `Domain.Common`.
  // Without it, EVERY .NET project with a `File`-typed field failed to build
  // (CS0246 on the create + update command records) and nothing caught it,
  // because no corpus fixture declared one until `file-download.ddd` (M-T6.39).
  // Unconditional, matching the three sibling usings above and the
  // request/response emitters — the namespace is emitted for every project.
  return `// Auto-generated.
using Mediator;
using ${args.ns}.${ROLE_ROOT.Domain}.Ids;
using ${args.ns}.${ROLE_ROOT.Domain}.ValueObjects;
using ${args.ns}.${ROLE_ROOT.Domain}.Enums;
using ${args.ns}.${ROLE_ROOT.Domain}.Common;
${extra}
namespace ${args.ns}.${ROLE_ROOT.Application}.${plural(args.aggName)}.Commands;

public sealed record ${args.commandName}(${args.commandParams}) : ${sig};
`;
}

export function renderCommandHandler(args: {
  ns: string;
  aggName: string;
  handlerName: string;
  commandName: string;
  returnType?: string;
  body: string;
  /** Additional constructor-injected dependencies — used by the
   * extern dispatcher to inject the user's `IXAggHandler`. */
  extraDeps?: { type: string; field: string }[];
  /** Extra `using` namespaces to add to the file's import list. */
  extraUsings?: string[];
}): string {
  const ret = args.returnType ?? "Unit";
  const deps = args.extraDeps ?? [];
  const allFields = [
    `    private readonly I${args.aggName}Repository _repo;`,
    ...deps.map((d) => `    private readonly ${d.type} ${d.field};`),
  ];
  const ctorParams = [
    `I${args.aggName}Repository repo`,
    ...deps.map((d) => `${d.type} ${d.field.replace(/^_/, "")}`),
  ].join(", ");
  const ctorBody = [
    "_repo = repo",
    ...deps.map((d) => `${d.field} = ${d.field.replace(/^_/, "")}`),
  ].join("; ");
  // Deduped against the fixed set below (CS0105): a gate quantifying over
  // the handler's own aggregate names its namespace again.
  const fixedUsings = new Set(
    [
      `${ROLE_ROOT.Domain}.Common`,
      `${ROLE_ROOT.Domain}.Ids`,
      `${ROLE_ROOT.Domain}.ValueObjects`,
      `${ROLE_ROOT.Domain}.Enums`,
      `Domain.${plural(args.aggName)}`,
    ].map((n) => `${args.ns}.${n}`),
  );
  const extraUsings = [...new Set(args.extraUsings ?? [])]
    .filter((u) => !fixedUsings.has(u))
    .map((u) => `using ${u};`)
    .join("\n");
  return nameHandlerInstances(
    `// Auto-generated.
using System.Threading;
using System.Threading.Tasks;
using Mediator;
using ${args.ns}.${ROLE_ROOT.Domain}.${plural(args.aggName)};
${BCL_COLLIDING_TYPE_NAMES.has(args.aggName) ? `using ${args.aggName} = ${args.ns}.${ROLE_ROOT.Domain}.${plural(args.aggName)}.${args.aggName};\n` : ""}using ${args.ns}.${ROLE_ROOT.Domain}.Common;
using ${args.ns}.${ROLE_ROOT.Domain}.Ids;
using ${args.ns}.${ROLE_ROOT.Domain}.ValueObjects;
using ${args.ns}.${ROLE_ROOT.Domain}.Enums;
${extraUsings ? extraUsings + "\n" : ""}
namespace ${args.ns}.${ROLE_ROOT.Application}.${plural(args.aggName)}.Commands;

public sealed class ${args.handlerName} : ICommandHandler<${args.commandName}, ${ret}>
{
${allFields.join("\n")}
    public ${args.handlerName}(${ctorParams})
    {
        ${ctorBody};
    }

    public async ValueTask<${ret}> Handle(${args.commandName} command, CancellationToken cancellationToken)
    {
${args.body}    }
}
`,
    args.aggName,
    deps,
  );
}

export function renderQuery(args: {
  ns: string;
  aggName: string;
  queryName: string;
  queryParams: string;
  returnType: string;
  /** Extra `using` namespaces (e.g. Domain.Common for a `Paged<T>` return). */
  extraUsings?: string[];
}): string {
  const extra = (args.extraUsings ?? []).map((u) => `using ${u};`).join("\n");
  return `// Auto-generated.
using Mediator;
using ${args.ns}.${ROLE_ROOT.Domain}.Ids;
using ${args.ns}.${ROLE_ROOT.Domain}.Enums;
using ${args.ns}.${ROLE_ROOT.Application}.${plural(args.aggName)}.Responses;
${extra ? extra + "\n" : ""}
namespace ${args.ns}.${ROLE_ROOT.Application}.${plural(args.aggName)}.Queries;

public sealed record ${args.queryName}(${args.queryParams}) : IQuery<${args.returnType}>;
`;
}

export function renderQueryHandler(args: {
  ns: string;
  aggName: string;
  handlerName: string;
  queryName: string;
  returnType: string;
  body: string;
  /** Additional constructor-injected dependencies — used by slice
   *  1C to inject `ICurrentUserAccessor` for finds whose
   *  filter references currentUser. */
  extraDeps?: { type: string; field: string }[];
  /** Extra `using` namespaces to add to the file's import list. */
  extraUsings?: string[];
}): string {
  const deps = args.extraDeps ?? [];
  const allFields = [
    `    private readonly I${args.aggName}Repository _repo;`,
    ...deps.map((d) => `    private readonly ${d.type} ${d.field};`),
  ];
  const ctorParams = [
    `I${args.aggName}Repository repo`,
    ...deps.map((d) => `${d.type} ${d.field.replace(/^_/, "")}`),
  ].join(", ");
  const ctorBody = [
    "_repo = repo",
    ...deps.map((d) => `${d.field} = ${d.field.replace(/^_/, "")}`),
  ].join("; ");
  // Deduped against the fixed set below (CS0105): a gate quantifying over
  // the handler's own aggregate names its namespace again.
  const fixedUsings = new Set(
    [
      `${ROLE_ROOT.Domain}.Ids`,
      `${ROLE_ROOT.Domain}.ValueObjects`,
      `${ROLE_ROOT.Domain}.Enums`,
      `Domain.${plural(args.aggName)}`,
      `Application.${plural(args.aggName)}.Responses`,
    ].map((n) => `${args.ns}.${n}`),
  );
  const extraUsings = [...new Set(args.extraUsings ?? [])]
    .filter((u) => !fixedUsings.has(u))
    .map((u) => `using ${u};`)
    .join("\n");
  return nameHandlerInstances(
    `// Auto-generated.
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Mediator;
using ${args.ns}.${ROLE_ROOT.Domain}.${plural(args.aggName)};
${BCL_COLLIDING_TYPE_NAMES.has(args.aggName) ? `using ${args.aggName} = ${args.ns}.${ROLE_ROOT.Domain}.${plural(args.aggName)}.${args.aggName};\n` : ""}using ${args.ns}.${ROLE_ROOT.Domain}.Ids;
using ${args.ns}.${ROLE_ROOT.Domain}.ValueObjects;
using ${args.ns}.${ROLE_ROOT.Domain}.Enums;
using ${args.ns}.${ROLE_ROOT.Application}.${plural(args.aggName)}.Responses;
${extraUsings ? extraUsings + "\n" : ""}
namespace ${args.ns}.${ROLE_ROOT.Application}.${plural(args.aggName)}.Queries;

public sealed class ${args.handlerName} : IQueryHandler<${args.queryName}, ${args.returnType}>
{
${allFields.join("\n")}
    public ${args.handlerName}(${ctorParams})
    {
        ${ctorBody};
    }

    public async ValueTask<${args.returnType}> Handle(${args.queryName} query, CancellationToken cancellationToken)
    {
${args.body}    }
}
`,
    args.aggName,
    deps,
  );
}
