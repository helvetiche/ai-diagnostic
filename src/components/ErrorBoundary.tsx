import { Component, type ErrorInfo, type ReactNode } from "react";

type Props = { children: ReactNode };
type State = { error: Error | null };

/** Keeps one broken screen from taking the whole window down silently. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Loupe AI UI error", error, info.componentStack);
  }

  render() {
    if (!this.state.error) {
      return this.props.children;
    }

    return (
      <div className="app-canvas flex min-h-screen items-center justify-center p-6">
        <div className="w-full max-w-xl border border-border bg-surface p-6 shadow-card">
          <h1 className="text-[16px] font-medium text-foreground">This screen failed to render</h1>
          <p className="mt-2 text-[12px] leading-5 text-muted-foreground">
            {this.state.error.message || "Unknown error"}
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-4 h-9 border border-border bg-surface-muted px-3 text-[12px] font-medium text-foreground hover:bg-accent"
          >
            Reload
          </button>
        </div>
      </div>
    );
  }
}
