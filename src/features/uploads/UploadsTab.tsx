import { useState, useEffect } from "react";
import {
  AlertTriangle,
  Check,
  Clock,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Send,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import Button from "../../components/ui/Button";
import { call, isTauri } from "../../lib/transport";
import QueueRow from "./QueueRow";
import { moveTo, pendingUploads, sameOrder, waitingPositions } from "./queueOrder";
import ConfirmDialog from "../../components/ConfirmDialog";
import StatusBadge from "../../components/ui/StatusBadge";
import {
  TransferBody,
  TransferEmpty,
  TransferEmptySection,
  TransferFilterChips,
  TransferSection,
  TransferStats,
  TransferToolbar,
} from "../transfers/TransferUI";
import UploadCard from "./UploadCard";
import UploadPrepareModal from "./UploadPrepareModal";
import TelegramGuideDialog from "./TelegramBotGuide";
import type { UploadItem } from "./types";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { t } from "../../utils/i18n";

interface UploadsTabProps {
  uploads: UploadItem[];
  language: AppLanguage;
  /** Result of the FTP write probe done by the library (null = checking). */
  writeOk: boolean | null;
  onCancel: (id: number) => void;
  onRetry: (id: number) => void;
  onRetryGroup?: (groupId: string) => Promise<unknown>;
  onRetryAllFailed?: () => Promise<unknown>;
  onDelete: (id: number, deleteRemote?: boolean) => void;
  onClearCompleted: () => void;
  /** Whole queue paused (nothing new starts). */
  queuePaused?: boolean;
  onPause?: (id: number) => void;
  onResume?: (id: number) => void;
  onPauseAll?: () => void;
  onResumeAll?: () => void;
  /** New order of the unfinished uploads. */
  onReorder?: (ids: number[]) => void;
  /** Opens Settings on the Telegram announcement channel. */
  onOpenTelegramSettings?: () => void;
}

export default function UploadsTab({
  uploads,
  language,
  writeOk,
  onCancel,
  onRetry,
  onRetryGroup,
  onRetryAllFailed,
  onDelete,
  onClearCompleted,
  queuePaused = false,
  onPause,
  onResume,
  onPauseAll,
  onResumeAll,
  onReorder,
  onOpenTelegramSettings,
}: UploadsTabProps) {
  // Uploads read local files, so new ones are added from the desktop app.
  // The web GUI it serves can still watch and steer the queue.
  const canAdd = isTauri();
  const [showModal, setShowModal] = useState(false);
  const [showTelegramGuide, setShowTelegramGuide] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [ffprobeAvailable, setFfprobeAvailable] = useState(false);
  const checkingWrite = writeOk === null;

  useEffect(() => {
    if (!canAdd) return;
    call<string | null>("check_ffprobe")
      .then((p) => setFfprobeAvailable(p != null))
      .catch(() => setFfprobeAvailable(false));
  }, [canAdd]);

  // The queue: running, waiting and paused uploads in the order they go up.
  const active = pendingUploads(uploads);
  const positions = waitingPositions(active);
  const history = uploads.filter(
    (u) =>
      u.status === "done" || u.status === "error" || u.status === "cancelled",
  );

  const uploading = uploads.filter((u) => u.status === "uploading").length;
  const queued = uploads.filter((u) => u.status === "queued").length;
  const pausedCount = uploads.filter((u) => u.status === "paused").length;
  const done = uploads.filter((u) => u.status === "done").length;
  const errors = uploads.filter((u) => u.status === "error").length;

  const es = language === "es";
  type Filter = "all" | "active" | "queued" | "paused" | "done" | "failed";
  const [filter, setFilter] = useState<Filter>("all");
  const filteredActive =
    filter === "all" || filter === "active"
      ? active
      : filter === "queued"
        ? active.filter((u) => u.status === "queued")
        : filter === "paused"
          ? active.filter((u) => u.status === "paused")
          : [];
  const filteredHistory =
    filter === "all"
      ? history
      : filter === "done"
        ? history.filter((u) => u.status === "done")
        : filter === "failed"
          ? history.filter((u) => u.status === "error")
          : [];
  const uploadBlocked = canAdd && !checkingWrite && writeOk === false;
  const [dragId, setDragId] = useState<number | null>(null);
  const canReorder = !!onReorder && active.length > 1;
  const move = (id: number, to: number) => {
    if (!onReorder) return;
    const next = moveTo(active, id, to);
    if (!sameOrder(next, active.map((u) => u.id))) onReorder(next);
  };

  const renderCard = (item: UploadItem) => (
    <UploadCard
      key={item.id}
      item={item}
      language={language}
      position={positions.get(item.id)}
      queuePaused={queuePaused}
      onCancel={onCancel}
      onRetry={onRetry}
      onDelete={onDelete}
      onPause={onPause}
      onResume={onResume}
    />
  );

  const renderQueued = (item: UploadItem) => {
    const index = active.findIndex((u) => u.id === item.id);
    if (!canReorder) return renderCard(item);
    return (
      <QueueRow
        key={item.id}
        language={language}
        label={item.media_title ?? item.filename}
        index={index}
        count={active.length}
        dragging={dragId === item.id}
        onMove={(to) => move(item.id, to)}
        onDragStart={() => setDragId(item.id)}
        onDragEnd={() => setDragId(null)}
        onDropHere={() => {
          if (dragId != null) move(dragId, index);
          setDragId(null);
        }}
      >
        {renderCard(item)}
      </QueueRow>
    );
  };

  return (
    <div
      style={{
        height: "100%",
        overflowY: "auto",
        overscrollBehavior: "contain",
        display: "flex",
        flexDirection: "column",
      }}
    >
      <TransferToolbar
        left={
          <>
            <TransferFilterChips
              active={filter}
              onChange={setFilter}
              chips={[
                { id: "all", label: es ? "Todo" : "All", count: uploads.length },
                { id: "active", label: es ? "Activas" : "Active", count: active.length },
                { id: "queued", label: es ? "En cola" : "Queued", count: queued },
                ...(pausedCount > 0
                  ? [{ id: "paused" as const, label: es ? "Pausadas" : "Paused", count: pausedCount }]
                  : []),
                { id: "done", label: es ? "Completadas" : "Done", count: done },
                { id: "failed", label: es ? "Con error" : "Failed", count: errors },
              ]}
            />
            {uploadBlocked && (
              <StatusBadge tone="danger" icon={AlertTriangle}>
                {t(language, "uploads.noFtpWrite")}
              </StatusBadge>
            )}
            {queuePaused && (
              <StatusBadge tone="warning" icon={Pause}>
                {es ? "Cola en pausa" : "Queue paused"}
              </StatusBadge>
            )}
          </>
        }
        right={
          <>
            <Button
              size="sm"
              variant="ghost"
              icon={Send}
              onClick={() => setShowTelegramGuide(true)}
              title={t(language, "telegramGuide.title")}
            >
              {t(language, "telegramGuide.button")}
            </Button>
            {errors > 0 && onRetryAllFailed && (
              <Button
                size="sm"
                variant="secondary"
                icon={RefreshCw}
                onClick={() => void onRetryAllFailed()}
              >
                {es ? `Reintentar fallidas (${errors})` : `Retry failed (${errors})`}
              </Button>
            )}
            {canAdd && (
              <Button
                size="sm"
                variant="primary"
                icon={Upload}
                disabled={uploadBlocked}
                onClick={() => setShowModal(true)}
              >
                {t(language, "uploads.upload")}
              </Button>
            )}
          </>
        }
      />

      <TransferBody>
        <TransferStats
          stats={[
            { icon: Loader2, label: es ? "Subiendo" : "Uploading", value: uploading, tone: "primary" },
            { icon: Clock, label: es ? "En cola" : "Queued", value: queued, tone: "neutral" },
            ...(pausedCount > 0
              ? [{ icon: Pause, label: es ? "Pausadas" : "Paused", value: pausedCount, tone: "warning" as const }]
              : []),
            { icon: Check, label: es ? "Completadas" : "Done", value: done, tone: "success" },
            { icon: X, label: es ? "Con error" : "Failed", value: errors, tone: "danger" },
          ]}
        />

        {uploads.length === 0 ? (
          <TransferEmpty
            icon={Upload}
            title={t(language, "upload.noUploads")}
            body={
              canAdd
                ? es
                  ? "Pulsa «Subir archivos» para añadir archivos a la cola."
                  : "Press “Upload files” to add files to the queue."
                : es
                  ? "Las subidas se añaden desde la app de escritorio. Aquí puedes ordenarlas, pausarlas y reanudarlas."
                  : "Uploads are added from the desktop app. Here you can reorder, pause and resume them."
            }
            action={
              canAdd ? (
                <Button
                  variant="primary"
                  icon={Upload}
                  disabled={uploadBlocked}
                  onClick={() => setShowModal(true)}
                >
                  {t(language, "uploads.upload")}
                </Button>
              ) : undefined
            }
          />
        ) : (
          <>
            {(filter === "all" || filter === "active" || filter === "queued" || filter === "paused") && (
            <TransferSection
              title={es ? "Cola" : "Queue"}
              count={filteredActive.length}
              action={
                queuePaused
                  ? onResumeAll && (
                      <Button size="sm" variant="primary" icon={Play} onClick={onResumeAll}>
                        {es ? "Reanudar todo" : "Resume all"}
                      </Button>
                    )
                  : onPauseAll &&
                    active.length > 0 && (
                      <Button size="sm" variant="secondary" icon={Pause} onClick={onPauseAll}>
                        {es ? "Pausar todo" : "Pause all"}
                      </Button>
                    )
              }
            >
              {queuePaused && (
                <TransferEmptySection
                  icon={Pause}
                  text={
                    es
                      ? "La cola está en pausa: no empieza ninguna subida hasta que pulses «Reanudar todo». Lo que ya se había subido se conserva."
                      : "The queue is paused: nothing starts until you press “Resume all”. What was already uploaded is kept."
                  }
                />
              )}
              {filteredActive.length > 0 ? (
                filteredActive.map(renderQueued)
              ) : (
                <TransferEmptySection
                  icon={Clock}
                  text={es ? "No hay subidas en curso ahora mismo." : "No uploads in progress right now."}
                />
              )}
            </TransferSection>
            )}

            {(filter === "all" || filter === "done" || filter === "failed") && (
            <TransferSection
              title={t(language, "upload.history")}
              count={filteredHistory.length}
              action={
                history.length > 0 ? (
                  <Button size="sm" variant="ghost" icon={Trash2} onClick={() => setConfirmClear(true)}>
                    {t(language, "upload.clearCompleted")}
                  </Button>
                ) : undefined
              }
            >
              {filteredHistory.length === 0 ? (
                <TransferEmptySection
                  icon={Check}
                  text={es ? "Todavía no hay historial de subidas." : "No upload history yet."}
                />
              ) : (
                (() => {
                  // Build groups in insertion order: each unique group_id keeps
                  // the position of its first-encountered item; ungrouped items
                  // render as singletons in their original position.
                  type Group = { groupId: string | null; items: UploadItem[] };
                  const groups: Group[] = [];
                  const byId = new Map<string, Group>();
                  for (const item of filteredHistory) {
                    const gid = item.group_id ?? null;
                    if (gid) {
                      let g = byId.get(gid);
                      if (!g) {
                        g = { groupId: gid, items: [] };
                        byId.set(gid, g);
                        groups.push(g);
                      }
                      g.items.push(item);
                    } else {
                      groups.push({ groupId: null, items: [item] });
                    }
                  }
                  return groups.map((g) => {
                    if (g.groupId === null) return renderCard(g.items[0]);
                    const errCount = g.items.filter((i) => i.status === "error").length;
                    const firstTitle =
                      g.items[0]?.media_title ?? g.items[0]?.filename ?? "";
                    return (
                      <div
                        key={g.groupId}
                        style={{ display: "flex", flexDirection: "column", gap: 8 }}
                      >
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            fontSize: 12.5,
                            color: "var(--color-text-muted)",
                          }}
                        >
                          <span
                            title={firstTitle}
                            style={{
                              flex: 1,
                              minWidth: 0,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            <strong style={{ color: "var(--color-text)" }}>{firstTitle}</strong>
                            {" · "}
                            {es ? `${g.items.length} episodios` : `${g.items.length} episodes`}
                          </span>
                          {errCount > 0 && (
                            <StatusBadge tone="warning" icon={AlertTriangle}>
                              {es ? `${errCount} con error` : `${errCount} failed`}
                            </StatusBadge>
                          )}
                          {errCount > 0 && onRetryGroup && (
                            <Button
                              size="sm"
                              variant="secondary"
                              icon={RefreshCw}
                              onClick={() => void onRetryGroup(g.groupId!)}
                            >
                              {es ? "Reintentar fallidas" : "Retry failed"}
                            </Button>
                          )}
                        </div>
                        {g.items.map(renderCard)}
                      </div>
                    );
                  });
                })()
              )}
            </TransferSection>
            )}
          </>
        )}

        {showModal && canAdd && (
          <UploadPrepareModal
            ffprobeAvailable={ffprobeAvailable}
            onClose={() => setShowModal(false)}
            onQueued={() => setShowModal(false)}
          />
        )}
        <TelegramGuideDialog
          open={showTelegramGuide}
          language={language}
          onClose={() => setShowTelegramGuide(false)}
          onOpenSettings={
            onOpenTelegramSettings
              ? () => {
                  setShowTelegramGuide(false);
                  onOpenTelegramSettings();
                }
              : undefined
          }
        />
      </TransferBody>
      <ConfirmDialog
        open={confirmClear}
        title={es ? "Limpiar el historial" : "Clear the history"}
        description={
          es
            ? "Se quitan de la lista las subidas terminadas. En el servidor FTP no se borra nada."
            : "Finished uploads leave the list. Nothing is deleted on the FTP server."
        }
        confirmLabel={es ? "Limpiar" : "Clear"}
        cancelLabel={es ? "Cancelar" : "Cancel"}
        onCancel={() => setConfirmClear(false)}
        onConfirm={() => {
          setConfirmClear(false);
          onClearCompleted();
        }}
      />
    </div>
  );
}
