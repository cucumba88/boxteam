import { Component, type ErrorInfo, type ReactNode } from "react";
import { RotateCw, TriangleAlert } from "lucide-react";
import { TransferEmpty } from "../features/transfers/TransferUI";
import type { AppLanguage } from "../utils/mediaLanguage";
import Button from "./ui/Button";

interface Props {
  language: AppLanguage;
  /** What is on screen: going somewhere else clears the error. */
  section: string;
  children: ReactNode;
}

interface State {
  failed: boolean;
  retried: boolean;
}

/** An error while drawing one section stays in it: the menu keeps working. */
export default class SectionErrorBoundary extends Component<Props, State> {
  state: State = { failed: false, retried: false };

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`Section "${this.props.section}" crashed while rendering:`, error, info.componentStack);
  }

  componentDidUpdate(previous: Props) {
    if (previous.section !== this.props.section && (this.state.failed || this.state.retried)) {
      this.setState({ failed: false, retried: false });
    }
  }

  retry = () => {
    // A part of the app that could not be downloaded needs the whole reload.
    if (this.state.retried) window.location.reload();
    else this.setState({ failed: false, retried: true });
  };

  render() {
    if (!this.state.failed) return this.props.children;
    const es = this.props.language === "es";
    return (
      <div role="alert" style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
        <TransferEmpty
          icon={TriangleAlert}
          title={es ? "Esta sección ha fallado" : "This section failed"}
          body={es ? "El resto de la app sigue funcionando. Inténtalo otra vez o ve a otra sección." : "The rest of the app still works. Try again or go to another section."}
          action={
            <Button variant="primary" icon={RotateCw} onClick={this.retry}>
              {es ? "Reintentar" : "Try again"}
            </Button>
          }
        />
      </div>
    );
  }
}
