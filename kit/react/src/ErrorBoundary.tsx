// Top-level error boundary — catches render-time exceptions so one broken
// component shows a readable fallback instead of a blank screen, and logs the
// error (surfaced in the Loom playground's "App logs" stream and captured by
// e2e console capture).
import { Component, type ErrorInfo, type ReactNode } from "react";
import { getLogger } from "./logger";
import { rootErrorTitle } from "./ErrorBoundary.params";

const log = getLogger("react");

interface Props {
  children: ReactNode;
}
interface State {
  error: Error | null;
}

const wrapStyle = { padding: 16, fontFamily: "system-ui, sans-serif" } as const;
const msgStyle = { whiteSpace: "pre-wrap", color: "#b91c1c" } as const;

export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    log.error("Uncaught render error:", error, info.componentStack);
  }

  override render(): ReactNode {
    if (this.state.error) {
      // Same testid as the app-shell's in-shell boundary.  This is the ROOT
      // one: a shell that throws on mount (an import that hands React a module
      // object) never reaches the in-shell boundary, so a gate keyed only on
      // that one passes a completely blank app.
      return (
        <div role="alert" data-testid="app-error" style={wrapStyle}>
          <h2 style={msgStyle}>{rootErrorTitle()}</h2>
          <pre style={msgStyle}>{this.state.error.message}</pre>
        </div>
      );
    }
    return this.props.children;
  }
}

export default ErrorBoundary;
