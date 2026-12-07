// ---------------------------------------------------------------------------
// Common types shared across the .NET emission: domain exception base
// classes + the IDomainEventDispatcher boundary.  Trivial substitution
// templates — pure string concatenation.
// ---------------------------------------------------------------------------

import {
  PAGED_DEFAULT_PAGE,
  PAGED_DEFAULT_PAGE_SIZE,
  PAGED_MAX_PAGE,
  PAGED_MAX_PAGE_SIZE,
} from "../../../ir/stdlib/generics.js";
import { RUNTIME_TABLES } from "../../../util/runtime-tables.js";
import { renderDotnetLogCallWithException } from "../../_obs/render-dotnet.js";
import { csMoneyGrammar } from "../codec-spelling.js";
import { CS_NAME } from "../cs-symbols.js";
import { ROLE_ROOT } from "../layout.js";
import { csFindAbsentException, csNotFoundException, csSentence } from "../wire-policy-cs.js";

export function renderCommon(
  ns: string,
  opts: {
    concurrencyException?: boolean;
    /** True when an aggregate declares a save-time precondition — the exception
     *  its guarded write raises. */
    savePrecondition?: boolean;
    file?: boolean;
    valueObjectInvariant?: boolean;
    /** A named aggregate rule can trip at the domain floor (M-T1.11 (c)) —
     *  `DomainException` then carries the rule's wire code and pointer. */
    domainFloorCodes?: boolean;
    /** An `extern` operation exists — its unfilled hook raises
     *  `ExternNotImplementedException`, answered 501. */
    extern?: boolean;
    /** Some aggregate dispatches inside an event-origin frame of its own (a
     *  tenant-scoped stream's, or a tenantOwned row's): a buffered event keeps
     *  the frame it was raised in, closed again by the time the scope flushes.
     *  Off ⇒ byte-identical. */
    deferralKeepsFrame?: boolean;
  } = {},
): string {
  const keep = opts.deferralKeepsFrame === true;
  // M-T1.11 (c): a NAMED invariant / field check / precondition throws its
  // `<Ctx>.<Owner>.rule.<name>` code and RFC 6901 pointer along with the text, so
  // DomainExceptionFilter answers the same `errors[]` entry the wire rung
  // carries.  Byte-identical without a named aggregate rule.
  // Every DomainException carries the refusing rung as `Kind`, apart from the
  // message a rule's own text replaces.
  const domainErrorKind = `/// <summary>Which rung of the domain floor refused a call — carried apart
/// from the message, which a rule's own text replaces.</summary>
public enum DomainErrorKind
{
    Precondition,
    Invariant,
}

`;
  const domainException = opts.domainFloorCodes
    ? `${domainErrorKind}public sealed class DomainException : ${CS_NAME.Exception}
{
    /// <summary>The rung that refused; null outside the precondition /
    /// invariant floor.</summary>
    public DomainErrorKind? Kind { get; }
    /// <summary>A named rule's <c>&lt;Ctx&gt;.&lt;Owner&gt;.rule.&lt;name&gt;</c> code (the same one the
    /// wire rung carries) and the RFC 6901 pointer its domain-floor
    /// <c>errors[]</c> entry names (M-T1.11 (c)).  Null for an unnamed
    /// rule.</summary>
    public string? RuleCode { get; }
    /// Named RulePointer, not Pointer: CA1720 ("identifier contains type
    /// name") is an ERROR under the csproj's latest-recommended analysis level
    /// with /warnaserror — the same trap WireFormatException.FieldPointer
    /// sidesteps below.
    public string? RulePointer { get; }
    /// <summary>The values the rule read — the wire <c>params</c> a client
    /// fills the rule's message placeholders from.  Null when it read none.</summary>
    public IReadOnlyDictionary<string, object?>? RuleParams { get; }
    public DomainException(string message, DomainErrorKind? kind = null, string? ruleCode = null, string? rulePointer = null, IReadOnlyDictionary<string, object?>? ruleParams = null) : base(message)
    {
        Kind = kind;
        RuleCode = ruleCode;
        RulePointer = rulePointer;
        RuleParams = ruleParams;
    }
}
`
    : `${domainErrorKind}public sealed class DomainException : ${CS_NAME.Exception}
{
    /// <summary>The rung that refused; null outside the precondition /
    /// invariant floor.</summary>
    public DomainErrorKind? Kind { get; }
    public DomainException(string message, DomainErrorKind? kind = null) : base(message)
    {
        Kind = kind;
    }
}
`;
  // A value object's invariant refused a value a domain BODY built (M-T5.1).
  // Its own exception, not a DomainException subclass (that class is sealed and
  // every project emits it), so the filter can answer it with an errors[] entry
  // ahead of the plain domain-floor arm.  Emitted only when a hosted value
  // object declares an invariant — nothing else can raise it.
  const valueObjectInvariant = opts.valueObjectInvariant
    ? `/// <summary>A value object's invariant refused a value (M-T5.1).
/// DomainExceptionFilter answers the domain-floor status with one RFC 7807
/// <c>errors[]</c> entry: the whole-request pointer <c>""</c> (the value was
/// computed by a body, so it names no request member), the rule's message,
/// its catalog code and the values the rule read as params.</summary>
public sealed class ValueObjectInvariantException : ${CS_NAME.Exception}
{
    public string ValueObject { get; }
    public string? RuleCode { get; }
    public IReadOnlyDictionary<string, object?>? RuleParams { get; }
    public ValueObjectInvariantException(string valueObject, string message, string? ruleCode = null, IReadOnlyDictionary<string, object?>? ruleParams = null)
        : base(message)
    {
        ValueObject = valueObject;
        RuleCode = ruleCode;
        RuleParams = ruleParams;
    }
}

`
    : "";
  // FileRef — the wire + jsonb shape a `File` field round-trips
  // ({url, key, contentType, size}); the object-store reference an upload
  // returns (M-T1.2).  PascalCase properties serialize camelCase via the
  // project's global JsonNamingPolicy, matching the Hono / other backends.
  // Emitted ONLY when a hosted aggregate declares a File field, so a File-free
  // project stays byte-identical.
  const fileRef = opts.file
    ? `/// <summary>The {url, key, contentType, size} an object-store upload
/// returns for a <c>File</c> field.</summary>
public sealed record FileRef(string Url, string Key, string ContentType, long Size);

`
    : "";
  // Optimistic-concurrency conflict exception — the persistence-neutral
  // sibling of EF's `DbUpdateConcurrencyException`.  The Dapper adapter's
  // version-CAS `SaveAsync` throws it when a guarded upsert affects zero rows
  // (stale write / stale `If-Match`); DomainExceptionFilter's Dapper arm maps
  // it to HTTP 409, exactly like the EF arm maps `DbUpdateConcurrencyException`.
  // Emitted ONLY on the Dapper path (EF has no need for it, so its output stays
  // byte-identical) — the `Microsoft.EntityFrameworkCore` type is unreferenced
  // under `persistence: dapper`, so the mapper needs a non-EF exception to key
  // the 409 arm on.
  const concurrencyException = opts.concurrencyException
    ? `/// <summary>Optimistic-concurrency failure — a <c>versioned</c> aggregate's
/// guarded Dapper upsert affected zero rows because the row was modified since
/// it was read (write-time CAS) or the client's <c>If-Match</c> expected
/// version no longer matched (think-time CAS).  DomainExceptionFilter maps this
/// to HTTP 409 — the persistence-neutral analogue of EF's
/// <c>DbUpdateConcurrencyException</c>.</summary>
public sealed class ConcurrencyConflictException : ${CS_NAME.Exception}
{
    // RS-40: the message IS the 409 detail ("<Aggregate> <id> was modified by another request").
    public ConcurrencyConflictException(string aggregate, object id) : base(${csSentence("version-conflict", "{aggregate} {id}")}) { }
}

`
    : "";
  // A save-time precondition failed: the guarded UPDATE / DELETE matched no
  // row, so the stored row no longer satisfies the declared predicate.
  // `Error` is the declared error's name; DomainExceptionFilter answers it with
  // that error's resolved status.  Emitted only when an aggregate declares one.
  const savePrecondition = opts.savePrecondition
    ? `/// <summary>A save-time precondition failed — the repository's guarded write
/// matched no row.  <c>Error</c> names the declared error the filter answers.</summary>
public sealed class SavePreconditionException : ${CS_NAME.Exception}
{
    public string Error { get; }
    public SavePreconditionException(string error, string aggregate, object id)
        : base($"{aggregate} {id} failed its save-time precondition ({error})")
    {
        Error = error;
    }
}

`
    : "";
  // An unfilled `extern` operation hook (`Domain/<Plural>/<Agg>.Extern.cs`):
  // its own exception so the filter answers 501 for exactly that, leaving any
  // other `NotImplementedException` a user hook or a stub raises a 500.
  const externNotImplemented = opts.extern
    ? `/// <summary>An <c>extern</c> operation's hook was never filled in.
/// DomainExceptionFilter maps this to HTTP 501; the message names the file to
/// write.</summary>
public sealed class ExternNotImplementedException : NotImplementedException
{
    public ExternNotImplementedException(string message) : base(message) { }
}

`
    : "";
  return `// Auto-generated.
using System;
using System.Collections.Generic;
using System.Data;
using System.Linq.Expressions;
using System.Threading;
using System.Threading.Tasks;
using ${ns}.${ROLE_ROOT.Domain}.Events;

namespace ${ns}.${ROLE_ROOT.Domain}.Common;

${domainException}
${concurrencyException}${savePrecondition}${valueObjectInvariant}${externNotImplemented}/// <summary>State-gate failure — an operation's 'when' predicate (the
/// canCommand gate) evaluated false against the loaded aggregate.
/// DomainExceptionFilter maps this to HTTP 409.</summary>
public sealed class DisallowedException : ${CS_NAME.Exception}
{
    public DisallowedException(string message) : base(message) { }
}

public sealed class AggregateNotFoundException : ${CS_NAME.Exception}
{
    public AggregateNotFoundException(string message) : base(message) { }
}

/// <summary>
/// Authorization failure — raised by <c>requires</c> expressions in
/// operation / workflow bodies when the resolved currentUser
/// doesn't satisfy the gate.  The DomainExceptionFilter maps this
/// to HTTP 403 (Forbidden), distinct from DomainException's 400
/// (Bad Request).
/// </summary>
public sealed class ForbiddenException : ${CS_NAME.Exception}
{
    public ForbiddenException(string message) : base(message) { }
}

/// <summary>
/// A wire value the caller sent cannot be parsed into its domain type —
/// money and datetime cross the wire as strings, so a price of "12,50" is a
/// malformed REQUEST, not a domain-rule failure.  Before this existed the
/// controllers called decimal.Parse bare and a bad value threw
/// FormatException, which no filter arm matched: the caller got 500 for input
/// the server itself refused.  DomainExceptionFilter renders this as the same
/// 422 + errors[] envelope FluentValidation and Hono's zod hook emit, so one
/// malformed field reads identically on every backend (M-T6.48).
/// </summary>
public sealed class WireFormatException : ${CS_NAME.Exception}
{
    /// <summary>RFC-6901 pointer to the offending field, e.g. <c>/price</c>.
    /// Named FieldPointer, not Pointer: CA1720 ("identifier contains type
    /// name") is an ERROR under /warnaserror and rejects the shorter name.</summary>
    public string FieldPointer { get; }
    /// <summary>The catalog code of the refusal (<c>field.money-grammar</c>, …)
    /// and the values its message names.</summary>
    public string Code { get; }
    public IReadOnlyDictionary<string, object?>? Params { get; }
    public WireFormatException(string fieldPointer, string message, string code, IReadOnlyDictionary<string, object?>? @params = null)
        : base(message)
    {
        FieldPointer = fieldPointer;
        Code = code;
        Params = @params;
    }

    /// <summary>node's money grammar, character for character:
    /// <c>${csMoneyGrammar()}</c> — ASCII digits only, no exponent, no
    /// leading '+', no surrounding whitespace and no GROUPING.  It gates the
    /// parse because no NumberStyles combination states it:
    /// <c>NumberStyles.Number</c> takes "12,50" as 1250 (the invariant
    /// thousands separator), and even AllowLeadingSign | AllowDecimalPoint
    /// still takes "+5", ".5" and "5.".  A hand loop rather than a Regex, so
    /// nothing depends on .NET's Unicode <c>\\d</c> or its <c>$</c> that also
    /// matches before a trailing newline.</summary>
    public static bool IsMoneyGrammar(string? value)
    {
        if (string.IsNullOrEmpty(value)) return false;
        var i = value[0] == '-' ? 1 : 0;
        var start = i;
        while (i < value.Length && value[i] >= '0' && value[i] <= '9') i++;
        if (i == start) return false;
        if (i == value.Length) return true;
        if (value[i] != '.') return false;
        var fraction = ++i;
        while (i < value.Length && value[i] >= '0' && value[i] <= '9') i++;
        return i > fraction && i == value.Length;
    }
}

/// <summary>
/// Wraps an exception thrown by a user-supplied <c>[ExternHandler]</c>
/// implementation, so the <see cref="DomainExceptionFilter"/> can emit a
/// 500 envelope that names the offending handler instead of the bare
/// <c>{ "error": "internal" }</c> operators see otherwise.  (An extern
/// aggregate OPERATION is an ordinary domain method — a hand-written
/// exception from its hook bubbles as a generic 500, the same as any other
/// op body.  This wrap + filter arm serves the application-layer extern
/// handler surface.)  Domain-layer exceptions
/// (DomainException, ForbiddenException, AggregateNotFoundException) are
/// NOT wrapped — they bubble through to their usual status codes.
/// </summary>
public sealed class ExternHandlerException : ${CS_NAME.Exception}
{
    public string OpName { get; }
    public string AggName { get; }
    public ExternHandlerException(string opName, string aggName, ${CS_NAME.Exception} inner)
        : base($"Extern handler '{opName}' on '{aggName}' threw: {inner.Message}", inner)
    {
        OpName = opName;
        AggName = aggName;
    }
}

/// <summary>
/// Marker for user-supplied extern application-layer handlers (the
/// <c>extern commandHandler</c> / <c>queryHandler</c> case-2 home).  The
/// Scrutor scan in <see cref="Program"/> picks up every class decorated with
/// this attribute and registers it under its implemented <c>I&lt;Name&gt;Handler</c>
/// port.  See <c>Application/Handlers/I&lt;Name&gt;Handler.cs</c> for the ports
/// the user must implement.  (Extern aggregate OPERATIONS use a domain
/// partial-method hook instead — no attribute, no scan; see
/// <c>Domain/&lt;Plural&gt;/&lt;Agg&gt;.Extern.cs</c>.)
/// </summary>
[AttributeUsage(AttributeTargets.Class, AllowMultiple = false, Inherited = false)]
public sealed class ExternHandlerAttribute : Attribute
{
}

/// <summary>
/// Domain-event dispatch boundary.  Replace the no-op default registration
/// in <see cref="Program"/> with an outbox-table writer or message-bus
/// publisher to wire events into your infrastructure.
/// </summary>
public interface IDomainEventDispatcher
{
    Task DispatchAsync(IDomainEvent ev, CancellationToken cancellationToken = default);

    /// <summary>
    /// Transactional-outbox capture (docs/channels.md).
    /// A repository calls this from INSIDE its write transaction — handing over
    /// that transaction (<c>null</c> on the EF path, where the shared
    /// <c>AppDbContext</c> IS the unit of work) — so a durable event's
    /// <c>${RUNTIME_TABLES.outbox}</c> row is staged by the very transaction that writes the
    /// aggregate: commit records "this event is owed", rollback erases both.
    /// Returns the events that still need dispatching AFTER the commit.
    /// The default records nothing and defers everything, so a project with no
    /// durable channel keeps the inline at-most-once path unchanged.
    /// </summary>
    Task<IReadOnlyList<IDomainEvent>> RecordDurableAsync(
        IReadOnlyList<IDomainEvent> events,
        System.Data.Common.DbTransaction? transaction = null,
        CancellationToken cancellationToken = default)
        => Task.FromResult(events);
}

/// <summary>
/// Buffers the aggregate events a repository would dispatch after its save,
/// while a CALLER-OWNED transaction is open, and releases them only once that
/// transaction has committed.  A repository's post-save dispatch is right when
/// the save owns its commit; inside a <c>transactional</c> workflow the save
/// only writes into the workflow's open transaction, so dispatching there
/// would announce a write a later statement can still roll back.  The
/// workflow handler opens a scope before <c>BeginTransactionAsync</c>, calls
/// <see cref="FlushAsync"/> after <c>CommitAsync</c>, and disposes it on every
/// path — a rollback disposes without flushing, discarding the buffer.
/// Durable capture (<c>RecordDurableAsync</c>) is untouched: the outbox row
/// still commits with the transaction.  Ambient via <see cref="AsyncLocal{T}"/>
/// so every repository the handler's scope resolves joins without a new port.
/// </summary>
public sealed class DomainEventDeferral : IDisposable
{
    private static readonly AsyncLocal<DomainEventDeferral?> _current = new();
    private readonly DomainEventDeferral? _previous;
${keep ? `    private readonly List<(IDomainEventDispatcher Dispatcher, IDomainEvent Event, ${CS_NAME.RequestContext}? Frame)> _buffered = new();` : `    private readonly List<(IDomainEventDispatcher Dispatcher, IDomainEvent Event)> _buffered = new();`}
    private bool _closed;
    private bool _joined;

    private DomainEventDeferral()
    {
        _previous = _current.Value;
        _current.Value = this;
    }

    public static DomainEventDeferral Begin() => new();

    /// <summary>Dispatch now, or buffer into the innermost open scope.</summary>
    public static Task DispatchAsync(IDomainEventDispatcher dispatcher, IDomainEvent ev, CancellationToken cancellationToken = default)
    {
        var scope = _current.Value;
        while (scope is { _closed: true }) scope = scope._previous;
        if (scope is null) return dispatcher.DispatchAsync(ev, cancellationToken);
${
  keep
    ? `        // The raising frame rides along: an event-sourced append raises inside
        // its stream tenant's event-origin frame, which is closed again by the
        // time the scope flushes — the outbox capture, the CloudEvents envelope
        // and a fold read the event's tenant from the frame the dispatch runs in.
        scope._buffered.Add((dispatcher, ev, ${CS_NAME.RequestContext}.Current));`
    : `        scope._buffered.Add((dispatcher, ev));`
}
        return Task.CompletedTask;
    }

    /// <summary>The innermost open scope's transaction is a caller's, not its own:
    /// the scope hands what it buffered to the enclosing open scope instead of
    /// dispatching it, so the events go out when the transaction that owns the
    /// writes commits.  Set by the unit of work when it joins an open transaction.</summary>
    public static void MarkJoined()
    {
        var scope = _current.Value;
        while (scope is { _closed: true }) scope = scope._previous;
        if (scope is not null) scope._joined = true;
    }

    /// <summary>Close the scope and dispatch what it buffered, in raise order.</summary>
    public async Task FlushAsync(CancellationToken cancellationToken = default)
    {
        Close();
        var pending = _buffered.ToArray();
        _buffered.Clear();
        if (_joined)
        {
            var parent = _previous;
            while (parent is { _closed: true }) parent = parent._previous;
            if (parent is not null)
            {
                parent._buffered.AddRange(pending);
                return;
            }
        }
${
  keep
    ? `        foreach (var (dispatcher, ev, frame) in pending)
        {
            using var __frame = frame is null || ReferenceEquals(frame, ${CS_NAME.RequestContext}.Current) ? null : ${CS_NAME.RequestContext}.Enter(frame);
            await dispatcher.DispatchAsync(ev, cancellationToken);
        }`
    : `        foreach (var (dispatcher, ev) in pending) await dispatcher.DispatchAsync(ev, cancellationToken);`
}
    }

    public void Dispose()
    {
        Close();
        _buffered.Clear();
    }

    private void Close()
    {
        if (_closed) return;
        _closed = true;
        if (ReferenceEquals(_current.Value, this)) _current.Value = _previous;
    }
}

/// <summary>
/// The paged carrier (payload-transport-layer.md, P3b).  Serializes camelCase to
/// the same wire JSON as the Hono / React backends (items/page/pageSize/total/
/// totalPages).  Used both domain-side (Paged&lt;Order&gt; off the repository) and
/// wire-side (Paged&lt;OrderResponse&gt; from the controller).  Every member is
/// always present, so each is published required; the carrier is never
/// model-bound, so the property-targeted [Required] is documentation only.
/// </summary>
public sealed record Paged<T>(
    [property: System.ComponentModel.DataAnnotations.Required] IReadOnlyList<T> Items,
    [property: System.ComponentModel.DataAnnotations.Required] int Page,
    [property: System.ComponentModel.DataAnnotations.Required] int PageSize,
    [property: System.ComponentModel.DataAnnotations.Required] int Total,
    [property: System.ComponentModel.DataAnnotations.Required] int TotalPages);

${fileRef}/// <summary>
/// Domain-termed read-scope bypass for a retrieval (the DSL <c>ignoring</c>
/// clause).  <c>All</c> skips every capability scope (<c>ignoring *</c>);
/// <c>Capabilities</c> names the specific capabilities to skip by their DOMAIN
/// names (<c>ignoring &lt;Cap&gt;</c>).  The infrastructure repository adapter
/// translates this to its own query-filter mechanism, so the domain repository
/// PORT stays ORM-neutral — no EF <c>IgnoreQueryFilters</c> vocabulary on the
/// interface (audit S7).
/// </summary>
public readonly record struct FilterBypass(bool All, IReadOnlyList<string> Capabilities)
{
    public static readonly FilterBypass None = new(false, ${CS_NAME.Array}.Empty<string>());
    public static FilterBypass BypassAll() => new(true, ${CS_NAME.Array}.Empty<string>());
    public static FilterBypass Bypass(params string[] capabilities) => new(false, capabilities);
}

/// <summary>
/// The commit boundary.  Orchestration handlers depend on
/// this instead of the concrete EF <c>AppDbContext</c>; the infrastructure
/// adapter opens the transaction on the SAME scoped DbContext the repositories
/// use, so a repository <c>SaveAsync</c> inside the transaction still commits
/// atomically — byte-identical semantics to the pre-port
/// <c>_db.Database.BeginTransactionAsync(...)</c>.
/// </summary>
public interface IUnitOfWork
{
    Task<IDomainTransaction> BeginTransactionAsync(CancellationToken cancellationToken = default);
    Task<IDomainTransaction> BeginTransactionAsync(IsolationLevel isolationLevel, CancellationToken cancellationToken = default);

    /// <summary>
    /// Runs <paramref name="body"/> in one transaction: the one already open on
    /// this scope, else a new one that commits when the body returns and rolls
    /// back when it throws.  A transaction opened here buffers the events its
    /// saves raise (<see cref="DomainEventDeferral"/>) and dispatches them after
    /// the commit.  A reaction runs through it, so a failure part-way through
    /// its body leaves none of its effects.
    /// </summary>
    Task RunInTransactionAsync(Func<Task> body, CancellationToken cancellationToken = default);

    /// <summary>
    /// <see cref="RunInTransactionAsync(Func{Task}, CancellationToken)"/> with the
    /// transaction this call opens pinned at <paramref name="isolationLevel"/>.  A
    /// transaction already open on this scope is joined as it is: its level was
    /// fixed when its owner opened it.
    /// </summary>
    Task RunInTransactionAsync(IsolationLevel isolationLevel, Func<Task> body, CancellationToken cancellationToken = default);
}

/// <summary>A domain-owned transaction handle — commit / rollback / dispose.</summary>
public interface IDomainTransaction : IAsyncDisposable
{
    Task CommitAsync(CancellationToken cancellationToken = default);
    Task RollbackAsync(CancellationToken cancellationToken = default);

    /// <summary>
    /// Writes the outbox rows of the durable events among <paramref name="events"/>
    /// in THIS transaction, so they commit with it, and returns the rest for
    /// dispatch after the commit.  A workflow's own durable emits are owed
    /// exactly when its writes commit.
    /// </summary>
    Task<IReadOnlyList<IDomainEvent>> CaptureDurableAsync(
        IDomainEventDispatcher dispatcher,
        IReadOnlyList<IDomainEvent> events,
        CancellationToken cancellationToken = default);
}

/// <summary>The shape a workflow event-stream record exposes to the event-store
/// port — the per-context log discriminator + stream key + gap-free version
/// (per-context log — event-log-architecture.md).</summary>
public interface IWorkflowEventRow
{
    string StreamType { get; }
    string StreamId { get; }
    int Version { get; }
}

/// <summary>
/// Append-only event-stream port for an event-sourced workflow.  The
/// workflow's stream lives in the shared per-context <c>&lt;ctx&gt;_events</c>
/// log (event-log-architecture.md), so every load / max-version scopes to the
/// caller's <c>streamType</c> discriminator — the correctness trap: streams
/// sharing one table must each fold only their own events.  The EF adapter
/// delegates 1:1 to the same scoped DbContext.
/// </summary>
public interface IWorkflowEventStore<TRow> where TRow : class, IWorkflowEventRow
{
    Task<List<TRow>> LoadStreamAsync(string streamType, string streamId, CancellationToken cancellationToken = default);
    Task<int> MaxVersionAsync(string streamType, string streamId, CancellationToken cancellationToken = default);
    void Append(TRow row);
    Task SaveChangesAsync(CancellationToken cancellationToken = default);
}

/// <summary>
/// Saga-state row port.  <c>FindAsync</c> returns the EF
/// change-TRACKED entity off the same scoped DbContext, so a subsequent
/// <c>state.Prop = …; SaveChangesAsync()</c> persists exactly as before.
/// </summary>
public interface ISagaStateStore<TRow> where TRow : class
{
    Task<TRow?> FindAsync(Expression<Func<TRow, bool>> predicate, CancellationToken cancellationToken = default);
    void Add(TRow row);
    Task SaveChangesAsync(CancellationToken cancellationToken = default);
}

/// <summary>
/// Projection read-model row port.  Same TRACKED-load +
/// upsert + flush contract as <see cref="ISagaStateStore{TRow}"/>, named for the
/// projection fold's read model.
/// </summary>
public interface IReadModelStore<TRow> where TRow : class
{
    Task<TRow?> FindAsync(Expression<Func<TRow, bool>> predicate, CancellationToken cancellationToken = default);
    void Add(TRow row);
    Task SaveChangesAsync(CancellationToken cancellationToken = default);
    /// <summary>
    /// Runs <paramref name="fold"/> and saves its row in one transaction with the
    /// consumer-inbox claim <c>(consumer, eventId)</c>; an event already claimed
    /// changes nothing, so a redelivery folds once.  A null
    /// <paramref name="eventId"/> (inline dispatch, never redelivered) folds
    /// without a claim.
    /// </summary>
    Task FoldOnceAsync(string consumer, string? eventId, Func<Task> fold, CancellationToken cancellationToken = default);
}
`;
}

export function renderNoopDispatcher(ns: string): string {
  return `// Auto-generated.
using System.Threading;
using System.Threading.Tasks;
using ${ns}.${ROLE_ROOT.Domain}.Common;
using ${ns}.${ROLE_ROOT.Domain}.Events;

namespace ${ns}.${ROLE_ROOT.Infrastructure}.Events;

/// <summary>Default implementation that drops domain events.</summary>
public sealed class NoopDomainEventDispatcher : IDomainEventDispatcher
{
    public Task DispatchAsync(IDomainEvent ev, CancellationToken cancellationToken = default)
        => Task.CompletedTask;
}
`;
}

/** The in-process dispatcher: publishes each domain event as a Mediator
 *  notification, so every `INotificationHandler<TEvent>` (workflow reactor /
 *  event-triggered starter) for it runs.  Uses the non-generic `Publish(object)`
 *  so dispatch is by the event's RUNTIME type (the concrete event), not the
 *  `IDomainEvent` interface.  Registered (replacing the no-op) when the
 *  deployable has channel-routed subscriptions.
 *
 *  Reactor failure isolation (H-28, workflow.md § "Reactor failures"): the
 *  request path dispatches AFTER the command's `SaveChangesAsync` committed, so
 *  a reactor throw must not turn that committed command into a 422/500.  By
 *  default a failure is logged `reactor_failed` and swallowed; the reactor's
 *  half-staged EF changes are detached so a later save in the same scope
 *  cannot commit them.  The outbox relay and the broker consumer resolve this
 *  concrete type and switch `IsolateReactorFailures` off for their scope — their
 *  retry / redelivery / dead-letter bookkeeping depends on the throw. */
export function renderInProcessDispatcher(ns: string, efDbContext = false): string {
  const detach = efDbContext
    ? `
        // Drop whatever the failed reactor staged but did not commit, so the
        // next SaveChangesAsync in this scope cannot persist half a reaction.
        if (_services.GetService(typeof(global::${ns}.${ROLE_ROOT.Infrastructure}.Persistence.AppDbContext)) is Microsoft.EntityFrameworkCore.DbContext db)
        {
            foreach (var entry in db.ChangeTracker.Entries().Where(e => e.State != Microsoft.EntityFrameworkCore.EntityState.Unchanged).ToList())
                entry.State = Microsoft.EntityFrameworkCore.EntityState.Detached;
        }`
    : "";
  return `// Auto-generated.
using System;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Mediator;
using Microsoft.Extensions.Logging;
using ${ns}.${ROLE_ROOT.Domain}.Common;
using ${ns}.${ROLE_ROOT.Domain}.Events;

namespace ${ns}.${ROLE_ROOT.Infrastructure}.Events;

/// <summary>Publishes domain events as Mediator notifications to their
/// reactor / starter handlers.  A handler failure is isolated (logged
/// <c>reactor_failed</c>, not rethrown) unless <see cref="IsolateReactorFailures"/>
/// is switched off — the relay / broker consumer do, because they retry on it.</summary>
public sealed class InProcessDomainEventDispatcher : IDomainEventDispatcher
{
    private readonly IMediator _mediator;
    private readonly IServiceProvider _services;
    private readonly ILogger<InProcessDomainEventDispatcher> _log;

    public InProcessDomainEventDispatcher(IMediator mediator, IServiceProvider services, ILogger<InProcessDomainEventDispatcher> log)
    {
        _mediator = mediator; _services = services; _log = log;
    }

    /// <summary>On (the request path) by default; the outbox relay and the
    /// broker consumer turn it off for their own scope.</summary>
    public bool IsolateReactorFailures { get; set; } = true;

    public async Task DispatchAsync(IDomainEvent ev, CancellationToken cancellationToken = default)
    {
        if (!IsolateReactorFailures)
        {
            await _mediator.Publish((object)ev, cancellationToken);
            return;
        }
        try
        {
            await _mediator.Publish((object)ev, cancellationToken);
        }
        catch (${CS_NAME.Exception} ex) when (ex is not OperationCanceledException)
        {
            ${renderDotnetLogCallWithException("reactorFailed", "ex", [
              { name: "handler", valueExpr: `"dispatch"` },
              { name: "event_type", valueExpr: "ev.GetType().Name" },
              { name: "event_id", valueExpr: `Guid.NewGuid().ToString()` },
              { name: "error", valueExpr: "ex.Message" },
            ])}${detach}
        }
    }
}
`;
}

/**
 * The `throw new AggregateNotFoundException(...)` a FIND-ABSENCE 404 raises —
 * the `T option` / `T?` miss.
 *
 * Kept separate from the by-id throw (which interpolates the RS-27 sentence
 * `"<Agg> <id> not found"`) because the two answer different questions and
 * RS-27 scopes the find miss OUT: it keeps the `"not_found"` token that node,
 * python, elixir and — since this — java and dotnet all send.  Same PRODUCER
 * either way, which is the whole of RS-27's "don't hand-roll a 404".
 *
 * Neither .NET find-absence arm may `return NotFound();` — ASP.NET's own bare
 * 404 never reaches `DomainExceptionFilter` and is rendered by
 * `ProblemDetailsFactory` instead, which gets FOUR members wrong at once:
 * `type` = the rfc9110 §15.5.5 URI instead of `about:blank`, `detail` = null,
 * `instance` = null, plus an injected `traceId` the envelope must not carry —
 * an [RS-22] violation on every count.
 *
 * The shared filter arm renders `Problem(context, 404, "Not Found", nf.Message,
 * …)`, whose helper sets `Type = "about:blank"` and `Instance` = the request
 * path and carries no traceId — so throwing lands on the golden envelope.
 *
 * Found 2026-08-05 by the caller-census drain, on the DAPPER leg, one backend
 * over from the identical java defect fixed in the same change: the census
 * named these finds as zero-caller routes, the first callers drove their miss
 * paths, and 28 of the leg's 28 wire divergences were this one bug.  The arms
 * are in the SHARED controller emitter (`emit/api.ts` — its only `usingDapper`
 * branch is the destroy FK catch), so the plain EF leg carried it identically.
 */
export function dotnetFindAbsenceThrow(ns: string): string {
  return `throw ${csFindAbsentException(ns)};`;
}

/**
 * The `throw new AggregateNotFoundException(...)` an ABSENT BY-KEY READ raises,
 * carrying the RS-27 sentence `"<Resource> <key> not found"`.
 *
 * The by-id aggregate read builds this inline in `emit/api.ts`; this is the same
 * throw for the read sites that are NOT the aggregate — the projection show
 * (`GET /api/projections/<p>/{key}`) and the workflow-instance show
 * (`…/instances/{id}`).  Those five arms (2 projection + 4 workflow-instance,
 * across the EF and Dapper adapters) still answered `return NotFound();` after
 * RS-27 and the caller-census drain had converted every other one — M-T6.31, an
 * INTRA-backend split: the same service answered the identical wire concept two
 * ways depending on which route you asked.
 *
 * `NotFound()` never reaches `DomainExceptionFilter`; ASP.NET's
 * `ProblemDetailsFactory` renders it instead, which gets FOUR members wrong at
 * once — `type` = the rfc9110 §15.5.5 URI rather than `about:blank`, `detail` =
 * null, `instance` = null, plus an injected `traceId` extension no other backend
 * sends.  Throwing routes the arm back through the one hand-built handler, whose
 * `Problem(context, 404, "Not Found", nf.Message, …)` supplies exactly the
 * envelope node / python / elixir emit.
 *
 * `resource` is the emitter-side name (`upperFirst(proj.name)` /
 * `upperFirst(wf.name)`), and `keyExpr` is the C# expression holding the
 * requested key — interpolated, so the sentence carries the value the caller
 * asked for.  Both spellings render the bare id value (the id records override
 * `ToString()`), so the bytes match the other four backends.
 */
export function dotnetNotFoundThrow(ns: string, resource: string, keyExpr: string): string {
  return `throw ${csNotFoundException(ns, `${resource} {${keyExpr}}`)};`;
}

/**
 * The four pagination query parameters of a paged read, as C# action-parameter
 * declarations.  Shared by the auto-derived controller (`cqrs/controller.ts`)
 * and the explicit-route emitter so the two cannot drift.
 *
 * `page` / `pageSize` carry a DECLARED range.  Only a lower bound was implied
 * before, so a large-but-in-contract `page × pageSize` overflowed the SQL
 * `OFFSET` (and, computed in `int`, could wrap negative) and the read 500s —
 * a server error reached by obeying the published schema (schemathesis F4).
 * `[Range]` is picked up by `[ApiController]`'s automatic model validation
 * (400 ValidationProblemDetails, the backend's standard invalid-parameter
 * answer) AND by Swashbuckle, which publishes `minimum`/`maximum`.  The
 * attribute is fully qualified so no `using` is added under /warnaserror.
 */
export function csPagedQueryParams(sortDefault = "id"): readonly string[] {
  return [
    `[FromQuery] [System.ComponentModel.DataAnnotations.Range(1, ${PAGED_MAX_PAGE})] int page = ${PAGED_DEFAULT_PAGE}`,
    `[FromQuery] [System.ComponentModel.DataAnnotations.Range(1, ${PAGED_MAX_PAGE_SIZE})] int pageSize = ${PAGED_DEFAULT_PAGE_SIZE}`,
    `[FromQuery] string sort = ${JSON.stringify(sortDefault)}`,
    '[FromQuery] string dir = "asc"',
  ];
}

/** The paged controls with the shared `id` sort default. */
export const CS_PAGED_QUERY_PARAMS: readonly string[] = csPagedQueryParams();
