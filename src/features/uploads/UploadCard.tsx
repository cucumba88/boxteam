import AccountTag from "../accounts/AccountTag";
import { useState } from "react";
import { Clock, Pause, Play, RefreshCw, Trash2, X } from "lucide-react";
import ConfirmDialog from "../../components/ConfirmDialog";
import type { UploadItem } from "./types";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { t } from "../../utils/i18n";
import { formatBytes, formatResolution } from "../../lib/format";
import {
  audioLabel,
  hdrShortLabel,
  isNotableHdr,
  isPremiumAudio,
} from "../../utils/techTags";
import Button from "../../components/ui/Button";
import StatusBadge from "../../components/ui/StatusBadge";
import {
  TransferCard,
  TransferError,
  TransferMeta,
  TransferNote,
  TransferProgress,
  formatElapsed,
  type TransferStatus,
} from "../transfers/TransferUI";

const TO_TRANSFER_STATUS: Record<UploadItem["status"], TransferStatus> = {
  queued: "queued",
  uploading: "active",
  paused: "paused",
  done: "done",
  error: "error",
  cancelled: "cancelled",
};

/** Which confirmation is open. Every removal asks first. */
type Confirm = null | "cancel" | "remove" | "deleteRemote";

interface UploadCardProps {
  item: UploadItem;
  language: AppLanguage;
  /** Place in line among the waiting uploads (1 = next to start). */
  position?: number;
  /** The whole queue is paused: waiting uploads won't start. */
  queuePaused?: boolean;
  onCancel: (id: number) => void;
  onRetry: (id: number) => void;
  onDelete: (id: number, deleteRemote?: boolean) => void;
  onPause?: (id: number) => void;
  onResume?: (id: number) => void;
}

export default function UploadCard({
  item,
  language,
  position,
  queuePaused = false,
  onCancel,
  onRetry,
  onDelete,
  onPause,
  onResume,
}: UploadCardProps) {
  const es = language === "es";
  const [confirm, setConfirm] = useState<Confirm>(null);
  const pct =
    item.bytes_total > 0
      ? Math.min(100, Math.round((item.bytes_done / item.bytes_total) * 100))
      : 0;
  const finished =
    item.status === "done" ||
    item.status === "error" ||
    item.status === "cancelled";
  const elapsedMs =
    item.started_at_ms && item.completed_at_ms
      ? item.completed_at_ms - item.started_at_ms
      : 0;
  const retrying =
    item.status === "uploading" &&
    (item.attempt ?? 0) > 0 &&
    (item.max_attempts ?? 0) > 1;
  const sentSoFar = item.bytes_done > 0 && item.bytes_total > 0;
  const partialOnServer =
    item.status === "uploading" || (item.status !== "done" && item.bytes_done > 0);
  const name = item.media_title ?? item.filename;

  const cancelText = partialOnServer && item.bytes_done > 0
    ? es
      ? `Se para la subida de «${name}» y se borra del servidor la parte ya subida (${formatBytes(item.bytes_done)}). Si solo quieres pararla un rato, mejor páusala: al reanudar sigue desde ahí.`
      : `"${name}" stops and the part already on the server (${formatBytes(item.bytes_done)}) is deleted. To stop it for a while, pause it instead: resuming continues from there.`
    : es
      ? `«${name}» sale de la cola sin subirse. Puedes volver a ponerla en cola desde el historial.`
      : `"${name}" leaves the queue without being uploaded. You can queue it again from the history.`;

  const removeText =
    item.status === "error" && item.bytes_done > 0
      ? es
        ? `Se borra del servidor el archivo a medias de «${item.filename}» (${formatBytes(item.bytes_done)}) y se quita de la lista. Ya no se podrá seguir desde ahí.`
        : `The partial file of "${item.filename}" (${formatBytes(item.bytes_done)}) is deleted from the server and removed from the list. It can't resume from there any more.`
      : es
        ? `Se quita «${item.filename}» de la lista. En el servidor FTP no se borra nada.`
        : `"${item.filename}" leaves the list. Nothing is deleted on the FTP server.`;

  return (
    <TransferCard
      status={TO_TRANSFER_STATUS[item.status]}
      statusLabel={t(language, `upload.status.${item.status}` as never)}
      title={name}
      subtitle={item.media_title ? item.filename : undefined}
      extraBadge={
        retrying ? (
          <StatusBadge tone="warning" icon={RefreshCw} title={item.error ?? undefined}>
            {es ? "Reintento" : "Retry"} {(item.attempt ?? 0) + 1}/{item.max_attempts}
          </StatusBadge>
        ) : undefined
      }
      actions={
        <>
          {(item.status === "queued" || item.status === "uploading") && onPause && (
            <Button size="sm" variant="secondary" icon={Pause} onClick={() => onPause(item.id)}>
              {es ? "Pausar" : "Pause"}
            </Button>
          )}
          {item.status === "paused" && onResume && (
            <Button size="sm" variant="primary" icon={Play} onClick={() => onResume(item.id)}>
              {es ? "Reanudar" : "Resume"}
            </Button>
          )}
          {(item.status === "queued" ||
            item.status === "uploading" ||
            item.status === "paused") && (
            <Button size="sm" variant="danger" icon={X} onClick={() => setConfirm("cancel")}>
              {t(language, "upload.cancel")}
            </Button>
          )}
          {(item.status === "error" || item.status === "cancelled") && (
            <Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => onRetry(item.id)}>
              {t(language, "upload.retry")}
            </Button>
          )}
          {/* Removing an entry from the list and deleting the uploaded file
              from the server are different intents. */}
          {finished && (
            <Button size="sm" variant="ghost" icon={X} onClick={() => setConfirm("remove")}>
              {item.status === "error" && item.bytes_done > 0
                ? es
                  ? "Descartar (borra el archivo a medias)"
                  : "Discard (deletes the partial file)"
                : es
                  ? "Quitar de la lista"
                  : "Remove from list"}
            </Button>
          )}
          {item.status === "done" && (
            <Button
              size="sm"
              variant="danger"
              icon={Trash2}
              onClick={() => setConfirm("deleteRemote")}
            >
              {es ? "Borrar del servidor" : "Delete from server"}
            </Button>
          )}
        </>
      }
    >
      <AccountTag accountId={item.account_id} />
      {/* What is being uploaded — the tags that end up in the library. */}
      <TransferMeta
        items={[
          !!item.resolution && { key: "res", label: formatResolution(item.resolution) },
          !!item.hdr && isNotableHdr(item.hdr) && {
            key: "hdr",
            label: hdrShortLabel(item.hdr),
            accent: true,
          },
          !!item.audio_codec && {
            key: "audio",
            label: audioLabel(item.audio_codec),
            accent: isPremiumAudio(item.audio_codec),
          },
          (finished || item.status === "paused" || item.status === "queued") &&
            item.bytes_total > 0 && {
              key: "size",
              label: formatBytes(item.bytes_total),
            },
          finished && elapsedMs > 1000 && { key: "time", label: formatElapsed(elapsedMs) },
          item.status === "error" &&
            sentSoFar && {
              key: "resume",
              label: es
                ? `Llegó al ${pct}% · al reintentar sigue desde ahí`
                : `Reached ${pct}% · retry resumes from there`,
            },
        ]}
      />
      {item.status === "uploading" && (
        <TransferProgress
          language={language}
          done={item.bytes_done}
          total={item.bytes_total}
          speedBps={item.speed_bps}
          direction="up"
        />
      )}
      {item.status === "queued" && (
        <TransferNote
          icon={Clock}
          text={queuedNote(es, position, queuePaused, sentSoFar, item.bytes_done, pct)}
        />
      )}
      {item.status === "paused" && (
        <TransferNote
          icon={Pause}
          text={
            sentSoFar
              ? es
                ? `Pausada en ${formatBytes(item.bytes_done)} (${pct}%) · al reanudar sigue desde ahí`
                : `Paused at ${formatBytes(item.bytes_done)} (${pct}%) · resumes from there`
              : es
                ? "Pausada · no empezará hasta que la reanudes"
                : "Paused · won't start until you resume it"
          }
        />
      )}
      {item.error && finished && <TransferError message={item.error} />}
      {/* Same in-app dialog as the rest of the app — window.confirm looks
          foreign and isn't reliable inside the Tauri webview. */}
      <ConfirmDialog
        open={confirm === "cancel"}
        title={es ? "Cancelar la subida" : "Cancel the upload"}
        description={cancelText}
        confirmLabel={es ? "Cancelar subida" : "Cancel upload"}
        cancelLabel={es ? "Volver" : "Back"}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          setConfirm(null);
          onCancel(item.id);
        }}
      />
      <ConfirmDialog
        open={confirm === "remove"}
        title={
          item.status === "error" && item.bytes_done > 0
            ? es
              ? "Descartar la subida"
              : "Discard the upload"
            : es
              ? "Quitar de la lista"
              : "Remove from list"
        }
        description={removeText}
        confirmLabel={
          item.status === "error" && item.bytes_done > 0
            ? es
              ? "Descartar"
              : "Discard"
            : es
              ? "Quitar"
              : "Remove"
        }
        cancelLabel={es ? "Cancelar" : "Cancel"}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          setConfirm(null);
          onDelete(item.id, false);
        }}
      />
      <ConfirmDialog
        open={confirm === "deleteRemote"}
        title={es ? "Borrar del servidor FTP" : "Delete from the FTP server"}
        description={
          es
            ? `Se borrará «${item.filename}» del servidor. No se puede deshacer.`
            : `"${item.filename}" will be deleted from the server. This can't be undone.`
        }
        confirmLabel={es ? "Borrar del servidor" : "Delete from server"}
        cancelLabel={es ? "Cancelar" : "Cancel"}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          setConfirm(null);
          onDelete(item.id, true);
        }}
      />
    </TransferCard>
  );
}

function queuedNote(
  es: boolean,
  position: number | undefined,
  queuePaused: boolean,
  resumes: boolean,
  bytesDone: number,
  pct: number,
): string {
  const place =
    position == null ? "" : position === 1 ? (es ? " · la siguiente" : " · next up") : ` · nº ${position}`;
  const head = queuePaused
    ? es
      ? `En cola${place} · esperando a «Iniciar cola»`
      : `Queued${place} · waiting for “Start queue”`
    : es
      ? `En cola${place}`
      : `Queued${place}`;
  if (resumes) {
    return es
      ? `${head} · seguirá desde ${formatBytes(bytesDone)} (${pct}%)`
      : `${head} · will resume from ${formatBytes(bytesDone)} (${pct}%)`;
  }
  return queuePaused || position != null ? head : es ? "Esperando en cola…" : "Waiting in queue…";
}
