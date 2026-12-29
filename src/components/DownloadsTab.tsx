import { useKeptState, useScrollMemory } from "../hooks/useScrollMemory";
import LoadFailed from "./LoadFailed";
import AccountTag from "../features/accounts/AccountTag";
import { useState } from "react";
import {
  Check,
  Clock,
  Download,
  Folder,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Trash2,
  X,
  type LucideIcon,
} from "lucide-react";
import type { DownloadItem } from "../hooks/useDownloads";
import type { AppLanguage } from "../utils/mediaLanguage";
import { t } from "../utils/i18n";
import { isTauri } from "../lib/transport";
import { formatBytes } from "../lib/format";
import { percentOf } from "../lib/progressFormat";
import { useIsMobile } from "../hooks/useIsMobile";
import Button, { type ButtonVariant } from "./ui/Button";
import IconButton from "./ui/IconButton";
import { SkeletonRows } from "./Skeletons";
import ConfirmDialog from "./ConfirmDialog";
import {
  TransferBody,
  TransferCard,
  TransferCompactCard,
  TransferEmpty,
  TransferEmptySection,
  TransferError,
  TransferFilterChips,
  TransferMeta,
  TransferNote,
  TransferProgress,
  TransferSection,
  TransferStats,
  TransferToolbar,
  formatElapsed,
  formatSpeed,
  type TransferStatus,
} from "../features/transfers/TransferUI";

function shortPath(p: string): string {
  const parts = p.replace(/\\/g, "/").split("/").filter(Boolean);
  if (parts.length <= 2) return p;
  return "…/" + parts.slice(-2).join("/");
}

const TO_TRANSFER_STATUS: Record<DownloadItem["status"], TransferStatus> = {
  queued: "queued",
  downloading: "active",
  paused: "paused",
  done: "done",
  error: "error",
  cancelled: "cancelled",
};

interface RowAction {
  icon: LucideIcon;
  label: string;
  hint?: string;
  run: () => void;
  variant?: ButtonVariant;
}

function DownloadRow({
  item,
  language,
  compact,
  poster,
  onCancel,
  onPause,
  onRetry,
  onOpenFolder,
  onDelete,
}: {
  item: DownloadItem;
  language: AppLanguage;
  /** Phone: a lower card with the poster and icon buttons. */
  compact: boolean;
  poster: string | null;
  onCancel: () => void;
  onPause: () => void;
  onRetry: () => void;
  onOpenFolder: () => void;
  onDelete: () => void;
}) {
  const es = language === "es";
  const isActive = item.status === "queued" || item.status === "downloading";
  const isPaused = item.status === "paused";
  const reconnecting = item.status === "downloading" && (item.attempt ?? 0) > 0;
  const pct = percentOf(item.bytes_done, item.bytes_total);
  // Bytes waiting on disk that the download goes on from.
  const halfway = item.bytes_done > 0 && item.bytes_done < item.bytes_total;
  const canRetry = item.status === "error" || item.status === "cancelled";
  const isDone = item.status === "done";
  const canOpenFolder = isDone && isTauri();
  const finished = isDone || canRetry;
  const elapsed =
    item.started_at_ms && (item.completed_at_ms || isDone)
      ? (item.completed_at_ms ?? Date.now()) - item.started_at_ms
      : 0;

  const actions: RowAction[] = [
    ...(isActive ? [{ icon: Pause, label: t(language, "downloads.pause"), run: onPause }] : []),
    ...(isPaused ? [{ icon: Play, label: t(language, "downloads.resume"), run: onRetry, variant: "primary" as const }] : []),
    ...(isActive || isPaused
      ? [{ icon: X, label: t(language, "downloads.cancel"), run: onCancel, variant: "danger" as const }]
      : []),
    ...(canRetry
      ? [
          item.status === "error" && halfway
            ? { icon: Play, label: t(language, "downloads.resume"), run: onRetry }
            : { icon: RefreshCw, label: t(language, "downloads.retry"), run: onRetry },
        ]
      : []),
    // Fetches the file again; the copy on disk is replaced only once the new
    // one is complete and has the server's size.
    ...(isDone
      ? [
          {
            icon: RotateCcw,
            label: t(language, "downloads.redownload"),
            hint: t(language, "detail.redownloadHint"),
            run: onRetry,
          },
        ]
      : []),
    ...(canOpenFolder ? [{ icon: Folder, label: t(language, "downloads.openFolder"), run: onOpenFolder }] : []),
    ...(finished
      ? [{ icon: Trash2, label: t(language, "downloads.delete"), run: onDelete, variant: "ghost" as const }]
      : []),
  ];
  // Reconnecting: the connection was cut and it goes on by itself.
  const statusLabel = t(language, (reconnecting ? "downloads.reconnecting" : `downloads.${item.status}`) as never);
  const title = item.media_title ?? item.filename;
  const progress = item.status === "downloading" && (
    <TransferProgress
      language={language}
      done={item.bytes_done}
      total={item.bytes_total}
      speedBps={item.speed_bps}
      direction="down"
    />
  );
  const error = item.status === "error" && item.error && <TransferError message={item.error} />;

  if (compact) {
    const facts = [
      isPaused && halfway && `${pct}%`,
      item.bytes_total > 0 && formatBytes(item.bytes_total),
      elapsed > 1000 && formatElapsed(elapsed),
    ].filter(Boolean);
    return (
      <TransferCompactCard
        status={TO_TRANSFER_STATUS[item.status]}
        // The progress line already says it is downloading.
        statusLabel={progress && !reconnecting ? undefined : statusLabel}
        title={title}
        poster={poster}
        facts={progress ? undefined : facts.join(" · ")}
        actions={actions.map(({ icon, label, hint, run, variant }) => (
          <IconButton key={label} size="lg" icon={icon} label={hint ?? label} variant={variant ?? "ghost"} onClick={run} />
        ))}
        footer={error}
      >
        <AccountTag accountId={item.account_id} />
        {progress}
      </TransferCompactCard>
    );
  }

  return (
    <TransferCard
      status={TO_TRANSFER_STATUS[item.status]}
      statusLabel={statusLabel}
      title={title}
      subtitle={item.media_title ? item.filename : undefined}
      actions={actions.map(({ icon, label, hint, run, variant }) => (
        <Button key={label} size="sm" variant={variant ?? "secondary"} icon={icon} title={hint} onClick={run}>
          {label}
        </Button>
      ))}
    >
      <AccountTag accountId={item.account_id} />
      {progress}
      {item.status === "queued" && (
        <TransferNote icon={Clock} text={t(language, "downloads.waiting")} />
      )}
      {isPaused && (
        <TransferNote
          icon={Pause}
          text={
            halfway
              ? es
                ? `Pausada en ${formatBytes(item.bytes_done)} de ${formatBytes(item.bytes_total)} (${pct}%) · al reanudar sigue desde ahí`
                : `Paused at ${formatBytes(item.bytes_done)} of ${formatBytes(item.bytes_total)} (${pct}%) · resumes from there`
              : es
                ? "Pausada · no empezará hasta que la reanudes"
                : "Paused · won't start until you resume it"
          }
        />
      )}
      {finished && (
        <TransferMeta
          items={[
            item.bytes_total > 0 && {
              key: "size",
              label: formatBytes(item.bytes_total),
            },
            item.status === "error" &&
              halfway && {
                key: "resume",
                label: es ? `Llegó al ${pct}%` : `Reached ${pct}%`,
              },
            elapsed > 1000 && { key: "time", label: formatElapsed(elapsed) },
            !!item.local_path && {
              key: "path",
              label: shortPath(item.local_path),
              title: item.local_path,
            },
          ]}
        />
      )}
      {error}
    </TransferCard>
  );
}

type Filter = "all" | "active" | "queued" | "paused" | "done" | "failed";

export default function DownloadsTab({
  language,
  downloads,
  ready,
  failed,
  onReload,
  posterOf,
  cancelDownload,
  pauseDownload,
  clearCompleted,
  retryDownload,
  openDownloadFolder,
  deleteDownload,
}: {
  language: AppLanguage;
  downloads: DownloadItem[];
  /** The queue has been read: an empty one is really empty. */
  ready: boolean;
  failed: boolean;
  onReload: () => void;
  /** TMDB poster path of the title in the library, if it is still there. */
  posterOf: (item: DownloadItem) => string | null;
  cancelDownload: (id: number) => Promise<unknown>;
  pauseDownload: (id: number) => Promise<unknown>;
  clearCompleted: () => Promise<unknown>;
  retryDownload: (id: number) => Promise<unknown>;
  openDownloadFolder: (localPath: string) => Promise<unknown>;
  deleteDownload: (id: number) => Promise<unknown>;
}) {
  const [filter, setFilter] = useKeptState<Filter>("downloads", "filter", () => "all");
  const scroller = useScrollMemory("downloads", filter);
  const isMobile = useIsMobile();
  const es = language === "es";
  // Deleting a download also deletes its file, and clearing drops the
  // history: both ask first.
  const [pendingDelete, setPendingDelete] = useState<DownloadItem | null>(null);
  // So does cancelling one that already has data.
  const [pendingCancel, setPendingCancel] = useState<DownloadItem | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const ACTIVE_ORDER: DownloadItem["status"][] = ["downloading", "queued", "paused"];
  const activeDownloads = [...downloads]
    .filter((item) => ACTIVE_ORDER.includes(item.status))
    .sort((a, b) => {
      if (a.status !== b.status) return ACTIVE_ORDER.indexOf(a.status) - ACTIVE_ORDER.indexOf(b.status);
      return (
        (b.started_at_ms ?? b.added_at_ms ?? 0) -
        (a.started_at_ms ?? a.added_at_ms ?? 0)
      );
    });

  const historyDownloads = [...downloads]
    .filter((item) => !ACTIVE_ORDER.includes(item.status))
    .sort(
      (a, b) =>
        (b.completed_at_ms ?? b.added_at_ms ?? 0) -
        (a.completed_at_ms ?? a.added_at_ms ?? 0),
    );

  const downloading = activeDownloads.filter((i) => i.status === "downloading").length;
  const queued = activeDownloads.filter((i) => i.status === "queued").length;
  const paused = activeDownloads.filter((i) => i.status === "paused").length;
  const done = historyDownloads.filter((i) => i.status === "done").length;
  const errors = historyDownloads.filter((i) => i.status === "error").length;
  const totalSpeed = activeDownloads
    .filter((i) => i.status === "downloading")
    .reduce((sum, i) => sum + (i.speed_bps ?? 0), 0);

  const filteredActive =
    filter === "all" || filter === "active"
      ? activeDownloads
      : filter === "queued" || filter === "paused"
        ? activeDownloads.filter((d) => d.status === filter)
        : [];
  const filteredHistory =
    filter === "all"
      ? historyDownloads
      : filter === "done"
        ? historyDownloads.filter((d) => d.status === "done")
        : filter === "failed"
          ? historyDownloads.filter((d) => d.status === "error")
          : [];

  // A filter like "Completadas" shouldn't leave an empty "En curso" block on top.
  const showActiveSection = filter === "all" || filter === "active" || filter === "queued" || filter === "paused";
  const showHistorySection = filter === "all" || filter === "done" || filter === "failed";

  const renderRow = (item: DownloadItem) => (
    <DownloadRow
      key={item.id}
      item={item}
      language={language}
      compact={isMobile}
      poster={isMobile ? posterOf(item) : null}
      onCancel={() => {
        if (item.bytes_done > 0) setPendingCancel(item);
        else void cancelDownload(item.id);
      }}
      onPause={() => void pauseDownload(item.id)}
      onRetry={() => void retryDownload(item.id)}
      onOpenFolder={() => void openDownloadFolder(item.local_path)}
      onDelete={() => setPendingDelete(item)}
    />
  );

  const shown = (n: number) => (ready ? n : undefined);

  return (
    <div
      ref={scroller}
      style={{
        height: "100%",
        overflowY: "auto",
        // Without this, "auto" above also lets the page move sideways.
        overflowX: "hidden",
        overscrollBehavior: "contain",
        display: "flex",
        flexDirection: "column",
      }}
    >
      <TransferToolbar
        left={
          <TransferFilterChips
            active={filter}
            onChange={setFilter}
            chips={[
              { id: "all", label: es ? "Todo" : "All", count: shown(downloads.length) },
              { id: "active", label: es ? "Activas" : "Active", count: shown(downloading + queued + paused) },
              { id: "queued", label: es ? "En cola" : "Queued", count: shown(queued) },
              ...(paused > 0 || filter === "paused"
                ? [{ id: "paused" as const, label: es ? "Pausadas" : "Paused", count: paused }]
                : []),
              { id: "done", label: es ? "Completadas" : "Done", count: shown(done) },
              { id: "failed", label: es ? "Con error" : "Failed", count: shown(errors) },
            ]}
          />
        }
        right={
          totalSpeed > 0 ? (
            <span
              style={{
                fontSize: 12,
                fontWeight: 700,
                color: "var(--color-primary)",
                whiteSpace: "nowrap",
              }}
            >
              ↓ {formatSpeed(totalSpeed)}
            </span>
          ) : undefined
        }
      />

      <TransferBody>
        {/* On a phone the filter chips already carry the numbers. */}
        {!isMobile && <TransferStats
          ready={ready}
          stats={[
            { icon: Loader2, label: es ? "Descargando" : "Downloading", value: downloading, tone: "primary" },
            { icon: Clock, label: es ? "En cola" : "Queued", value: queued, tone: "neutral" },
            { icon: Check, label: es ? "Completadas" : "Done", value: done, tone: "success" },
            { icon: X, label: es ? "Con error" : "Failed", value: errors, tone: "danger" },
          ]}
        />}

        {failed ? (
          <LoadFailed language={language} onRetry={onReload} />
        ) : downloads.length === 0 && !ready ? (
          <SkeletonRows label={t(language, "common.loading")} />
        ) : downloads.length === 0 ? (
          <TransferEmpty
            icon={Download}
            title={t(language, "downloads.emptyTitle")}
            body={t(language, "downloads.emptyBody")}
          />
        ) : (
          <>
            {showActiveSection && (
            <TransferSection
              title={t(language, "downloads.activeSection")}
              count={filteredActive.length}
            >
              {filteredActive.length > 0 ? (
                filteredActive.map(renderRow)
              ) : (
                <TransferEmptySection icon={Clock} text={t(language, "downloads.noActive")} />
              )}
            </TransferSection>
            )}

            {showHistorySection && (
            <TransferSection
              title={t(language, "downloads.historySection")}
              count={filteredHistory.length}
              action={
                historyDownloads.length > 0 ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={Trash2}
                    onClick={() => setConfirmClear(true)}
                  >
                    {t(language, "downloads.clearCompleted")}
                  </Button>
                ) : undefined
              }
            >
              {filteredHistory.length > 0 ? (
                filteredHistory.map(renderRow)
              ) : (
                <TransferEmptySection icon={Check} text={t(language, "downloads.noHistory")} />
              )}
            </TransferSection>
            )}
          </>
        )}
      </TransferBody>
      <ConfirmDialog
        open={pendingDelete !== null}
        title={es ? "Borrar la descarga" : "Delete the download"}
        description={
          es
            ? `Se borrará «${pendingDelete?.filename ?? ""}» de tu disco y de la lista. No se puede deshacer.`
            : `"${pendingDelete?.filename ?? ""}" will be deleted from your disk and the list. This can't be undone.`
        }
        confirmLabel={es ? "Borrar" : "Delete"}
        cancelLabel={es ? "Cancelar" : "Cancel"}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          const item = pendingDelete;
          setPendingDelete(null);
          if (item) void deleteDownload(item.id);
        }}
      />
      <ConfirmDialog
        open={pendingCancel !== null}
        title={es ? "Cancelar la descarga" : "Cancel the download"}
        description={
          es
            ? `Se para la descarga de «${pendingCancel?.media_title ?? pendingCancel?.filename ?? ""}» y se borra lo que ya se había bajado (${formatBytes(pendingCancel?.bytes_done ?? 0)}). Si solo quieres pararla un rato, mejor páusala: al reanudar sigue desde ahí.`
            : `"${pendingCancel?.media_title ?? pendingCancel?.filename ?? ""}" stops and what was already downloaded (${formatBytes(pendingCancel?.bytes_done ?? 0)}) is deleted. To stop it for a while, pause it instead: resuming continues from there.`
        }
        confirmLabel={es ? "Cancelar descarga" : "Cancel download"}
        cancelLabel={es ? "Volver" : "Back"}
        onCancel={() => setPendingCancel(null)}
        onConfirm={() => {
          const item = pendingCancel;
          setPendingCancel(null);
          if (item) void cancelDownload(item.id);
        }}
      />
      <ConfirmDialog
        open={confirmClear}
        title={es ? "Limpiar el historial" : "Clear the history"}
        description={
          es
            ? "Se quitan de la lista las descargas terminadas. Los archivos se quedan en tu disco."
            : "Finished downloads leave the list. The files stay on your disk."
        }
        confirmLabel={es ? "Limpiar" : "Clear"}
        cancelLabel={es ? "Cancelar" : "Cancel"}
        onCancel={() => setConfirmClear(false)}
        onConfirm={() => {
          setConfirmClear(false);
          void clearCompleted();
        }}
      />
    </div>
  );
}
