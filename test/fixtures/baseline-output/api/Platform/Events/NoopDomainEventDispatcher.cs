// Auto-generated.
using System.Threading;
using System.Threading.Tasks;
using Api.Kernel;

namespace Api.Platform.Events;

/// <summary>Default implementation that drops domain events.</summary>
public sealed class NoopDomainEventDispatcher : IDomainEventDispatcher
{
    public Task DispatchAsync(IDomainEvent ev, CancellationToken cancellationToken = default)
        => Task.CompletedTask;
}
