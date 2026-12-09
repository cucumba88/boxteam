import { Component, type ErrorInfo, type ReactNode } from "react";
import { t } from "../utils/i18n";

interface State {
  error: Error | null;
}

/**
 * Last line of defence: without it, any error while rendering unmounts the
 * whole tree and the window is left showing only its dark background, with
 * no way out but closing the app. Show what happened and offer a reload.
 */
export default class AppErrorBoundary extends Component<
  { children: ReactNode },
  State
> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("App crashed while rendering:", error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    // The configured language may be what failed to load; go by the locale.
    const language =
      typeof navigator !== "undefined" && navigator.language?.startsWith("en")
        ? "en"
        : "es";
    return (
      <div
        role="alert"
        style={{
          height: "100vh",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 14,
          padding: 24,
          textAlign: "center",
          background: "var(--color-bg)",
          color: "var(--color-text)",
          fontFamily: "var(--font-sans)",
        }}
      >
        <div style={{ fontSize: 18, fontWeight: 700 }}>
          {t(language, "app.crashTitle")}
        </div>
        <div
          style={{
            fontSize: 13,
            color: "var(--color-text-muted)",
            maxWidth: 460,
          }}
        >
          {t(language, "app.crashDetail")}
        </div>
        <code
          style={{
            fontSize: 12,
            color: "var(--color-text-muted)",
            maxWidth: 560,
            overflowWrap: "anywhere",
          }}
        >
          {error.message}
        </code>
        <button
          type="button"
          onClick={() => window.location.reload()}
          style={{
            background: "var(--color-primary)",
            border: "none",
            borderRadius: "var(--radius)",
            color: "#fff",
            fontSize: 13,
            fontWeight: 600,
            padding: "8px 16px",
            cursor: "pointer",
          }}
        >
          {t(language, "app.crashReload")}
        </button>
      </div>
    );
  }
}
