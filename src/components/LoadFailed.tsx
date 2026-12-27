import { CloudOff, RotateCw } from "lucide-react";
import { TransferEmpty } from "../features/transfers/TransferUI";
import type { AppLanguage } from "../utils/mediaLanguage";
import Button from "./ui/Button";

/** Where a section would say it is empty, when it doesn't know: the data
 *  could not be read. */
export default function LoadFailed({
  language,
  detail,
  onRetry,
}: {
  language: AppLanguage;
  /** What went wrong, for a person. */
  detail?: string;
  onRetry: () => void;
}) {
  const es = language === "es";
  return (
    <div role="alert">
      <TransferEmpty
        icon={CloudOff}
        title={es ? "No se ha podido cargar" : "It could not be loaded"}
        body={detail || (es ? "BoxTeam no responde. Tus datos siguen ahí: inténtalo de nuevo en un momento." : "BoxTeam isn't answering. Your data is still there: try again in a moment.")}
        action={
          <Button variant="primary" icon={RotateCw} onClick={onRetry}>
            {es ? "Reintentar" : "Try again"}
          </Button>
        }
      />
    </div>
  );
}
