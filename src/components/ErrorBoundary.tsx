import { Component, ReactNode, ErrorInfo } from "react";

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/**
 * React only unmounts the whole tree below the nearest error boundary when a
 * render throws -- with none anywhere in the app (audit F14), any single
 * render exception in any of the ~22 top-level components blanked the
 * entire screen with no message and no way back short of a manual reload.
 * class component is required here: error boundaries have no hook
 * equivalent (getDerivedStateFromError/componentDidCatch are class-only).
 */
export default class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  // Explicit here because this project's TS setup isn't picking up
  // Component<P, S>'s inherited `props`/`state` typing automatically --
  // both are set for real by React's own Component constructor at runtime,
  // this is purely to satisfy the type checker.
  declare props: ErrorBoundaryProps;
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("[ErrorBoundary] Caught a render error:", error, errorInfo.componentStack);
  }

  handleReload = () => {
    window.location.reload();
  };

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            minHeight: "100vh",
            padding: "24px",
            textAlign: "center",
            fontFamily: "system-ui, -apple-system, sans-serif",
            background: "#0f172a",
            color: "#e2e8f0",
          }}
        >
          <h1 style={{ fontSize: "18px", fontWeight: 700, marginBottom: "8px" }}>
            Coś poszło nie tak
          </h1>
          <p style={{ fontSize: "13px", color: "#94a3b8", maxWidth: "320px", lineHeight: 1.5, marginBottom: "20px" }}>
            Wystąpił nieoczekiwany błąd aplikacji. Spróbuj odświeżyć stronę -- Twoje dane są bezpieczne, zostały już zapisane wcześniej w bazie.
          </p>
          <button
            onClick={this.handleReload}
            style={{
              padding: "10px 20px",
              borderRadius: "10px",
              border: "none",
              background: "#4f46e5",
              color: "white",
              fontWeight: 700,
              fontSize: "13px",
              cursor: "pointer",
            }}
          >
            Odśwież aplikację
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
