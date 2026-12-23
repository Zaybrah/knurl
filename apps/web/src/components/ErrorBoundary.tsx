import { Button } from "@knurl/ui";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { reportError } from "../errors";

/**
 * Instead of a blank page when a screen throws: say so, report it, and offer a reload. Around a part that the screen
 * can do without, `instead` is what to show in its place.
 */
export class ErrorBoundary extends Component<{ children: ReactNode; instead?: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo) {
    reportError(error, info.componentStack ? `\nComponent stack:${info.componentStack}` : "");
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    if (this.props.instead !== undefined) return this.props.instead;
    return (
      <main className="phone" data-testid="crashed">
        <h1 className="phone-title">Something went wrong</h1>
        <p className="muted">
          Knurl hit an error on this screen. Reload to carry on: games are kept on the server, so nothing is lost.
        </p>
        <Button variant="primary" size="lg" block onClick={() => location.reload()}>
          Reload
        </Button>
        <a href="/">Back to the start</a>
      </main>
    );
  }
}
