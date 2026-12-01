// Auto-generated.
using System;
using System.Collections.Generic;
using System.Data;
using System.Linq.Expressions;
using System.Threading;
using System.Threading.Tasks;
using CatalogApi.Domain.Events;

namespace CatalogApi.Domain.Common;

/// <summary>Which rung of the domain floor refused a call — carried apart
/// from the message, which a rule's own text replaces.</summary>
public enum DomainErrorKind
{
    Precondition,
    Invariant,
}

public sealed class DomainException : Exception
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

/// <summary>A value object's invariant refused a value (M-T5.1).
/// DomainExceptionFilter answers the domain-floor status with one RFC 7807
/// <c>errors[]</c> entry: the whole-request pointer <c>""</c> (the value was
/// computed by a body, so it names no request member), the rule's message,
/// its catalog code and the values the rule read as params.</summary>
public sealed class ValueObjectInvariantException : Exception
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

/// <summary>State-gate failure — an operation's 'when' predicate (the
/// canCommand gate) evaluated false against the loaded aggregate.
/// DomainExceptionFilter maps this to HTTP 409.</summary>
public sealed class DisallowedException : Exception
{
    public DisallowedException(string message) : base(message) { }
}

public sealed class AggregateNotFoundException : Exception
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
public sealed class ForbiddenException : Exception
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
public sealed class WireFormatException : Exception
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
    /// <c>^-?[0-9]+(\.[0-9]+)?$</c> — ASCII digits only, no exponent, no
    /// leading '+', no surrounding whitespace and no GROUPING.  It gates the
    /// parse because no NumberStyles combination states it:
    /// <c>NumberStyles.Number</c> takes "12,50" as 1250 (the invariant
    /// thousands separator), and even AllowLeadingSign | AllowDecimalPoint
    /// still takes "+5", ".5" and "5.".  A hand loop rather than a Regex, so
    /// nothing depends on .NET's Unicode <c>\d</c> or its <c>$</c> that also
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
public sealed class ExternHandlerException : Exception
{
    public string OpName { get; }
    public string AggName { get; }
    public ExternHandlerException(string opName, string aggName, Exception inner)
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
    /// <c>_outbox</c> row is staged by the very transaction that writes the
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
    private readonly List<(IDomainEventDispatcher Dispatcher, IDomainEvent Event)> _buffered = new();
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
        scope._buffered.Add((dispatcher, ev));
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
        foreach (var (dispatcher, ev) in pending) await dispatcher.DispatchAsync(ev, cancellationToken);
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

/// <summary>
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
    public static readonly FilterBypass None = new(false, Array.Empty<string>());
    public static FilterBypass BypassAll() => new(true, Array.Empty<string>());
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
