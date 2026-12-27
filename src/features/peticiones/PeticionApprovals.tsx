import { useState } from "react";
import { Check, X } from "lucide-react";
import Button from "../../components/ui/Button";
import { pushToast } from "../../components/Toaster";
import { formInputCompact } from "../../lib/formStyles";
import type { AppLanguage } from "../../utils/mediaLanguage";
import AccountTag from "../accounts/AccountTag";
import { shortName, useWaitingPeticiones, type WaitingPeticion } from "./household";
import "./household.css";

const TMDB_IMG = "https://image.tmdb.org/t/p/w154";

interface PeticionApprovalsProps {
  language: AppLanguage;
  /** Says on which FTP each one is asked. */
  showFtp: boolean;
}

/** On top of Peticiones, for admins: what this install's users ask for and
 *  only goes out with a yes. Nothing when there is nothing to answer. */
export default function PeticionApprovals({ language, showFtp }: PeticionApprovalsProps) {
  const es = language === "es";
  const { waiting, busyId, failed, answer } = useWaitingPeticiones();
  const [rejecting, setRejecting] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  if (waiting.length === 0) return null;

  const decide = async (w: WaitingPeticion, approve: boolean) => {
    if (!(await answer(w.id, approve, approve ? undefined : reason))) return;
    setRejecting(null);
    pushToast({
      kind: approve ? "success" : "info",
      title: approve ? (es ? "Aprobada y enviada" : "Approved and sent") : es ? "Petición rechazada" : "Request rejected",
      subject: w.title,
    });
  };

  return (
    <section className="approvals" aria-label={es ? "Peticiones por aprobar" : "Requests to approve"}>
      <h2>{es ? `Por aprobar (${waiting.length})` : `To approve (${waiting.length})`}</h2>
      <ul>
        {waiting.map((w) => {
          const season = w.season == null ? null : w.season === 0 ? (es ? "Especiales" : "Specials") : `${es ? "Temporada" : "Season"} ${w.season}`;
          return (
            <li key={w.id} data-waiting={w.id}>
              {w.poster_path ? <img className="approvals-poster" src={`${TMDB_IMG}${w.poster_path}`} alt="" /> : <span className="approvals-poster" />}
              <div className="approvals-text">
                <strong>{w.title}</strong>
                <span>{[w.year, season, w.quality?.toUpperCase()].filter(Boolean).join(" · ")}</span>
                <span title={w.who}>{es ? `La pide ${shortName(w.who)}` : `Asked by ${shortName(w.who)}`}</span>
                {w.note && <q>{w.note}</q>}
                {showFtp && <AccountTag accountId={w.account_id} />}
              </div>
              {rejecting !== w.id && (
                <div className="approvals-actions">
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={X}
                    disabled={busyId != null}
                    onClick={() => {
                      setReason("");
                      setRejecting(w.id);
                    }}
                  >
                    {es ? "Rechazar" : "Reject"}
                  </Button>
                  <Button size="sm" variant="primary" icon={Check} disabled={busyId != null} onClick={() => void decide(w, true)}>
                    {es ? "Aprobar" : "Approve"}
                  </Button>
                </div>
              )}
              {rejecting === w.id && (
                <form
                  className="approvals-reason"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void decide(w, false);
                  }}
                >
                  <input
                    autoFocus
                    value={reason}
                    maxLength={300}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder={es ? "Motivo (opcional)" : "Reason (optional)"}
                    aria-label={es ? "Motivo del rechazo" : "Reject reason"}
                    style={formInputCompact}
                  />
                  <Button size="sm" variant="ghost" onClick={() => setRejecting(null)}>
                    {es ? "Cancelar" : "Cancel"}
                  </Button>
                  <Button size="sm" variant="danger" type="submit" disabled={busyId != null}>
                    {es ? "Rechazar" : "Reject"}
                  </Button>
                </form>
              )}
              {failed?.id === w.id && (
                <div role="alert" className="approvals-error">
                  {failed.message}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
