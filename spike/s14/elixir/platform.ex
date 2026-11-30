defmodule Api.Platform do
  @moduledoc false
  use Boundary, top_level?: true, deps: [Api.SharedKernel, Api.Repo], exports: [Telemetry, RequestContext, LogFormatter, PostCommit]
end
