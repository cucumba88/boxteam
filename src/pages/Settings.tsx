import { useEffect, useId, useMemo, useRef, useState } from "react";
import ConfirmDialog from "../components/ConfirmDialog";
import {
  AppWindow,
  ArchiveRestore,
  Bell,
  CircleHelp,
  Download,
  FolderCog,
  FolderTree,
  Gauge,
  Globe,
  HardDrive,
  Inbox,
  Languages,
  ListOrdered,
  MonitorPlay,
  Palette,
  Server,
  SlidersHorizontal,
  Sparkles,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import AppIcon from "../components/AppIcon";
import Toggle from "../components/Toggle";
import { setMark4kPosters, useMark4kPosters } from "../lib/posterBadges";
import { useQualityProfiles } from "../features/watchlist/useQualityProfiles";
import type { QualityProfile } from "../features/watchlist/types";
import {
  ProfileEditor,
  emptyForm,
  profileToForm,
  formToParams,
  type ProfileFormState,
} from "../features/watchlist/ProfileEditor";
import { formInputStandard, formSelectStandard } from "../lib/formStyles";
import type { AppLanguage } from "../utils/mediaLanguage";
import { t } from "../utils/i18n";
import {
  mergeInferredFolderTypes,
  parseFolderTypes,
} from "../utils/folderTypes";
import { call, isTauri, apiBase } from "../lib/transport";
import {
  markRatingsRefreshError,
  markRatingsRefreshRequested,
  useRatingsRefresh,
} from "../lib/ratingsRefreshState";
import { getConfig, invalidateConfig } from "../lib/configCache";
import { useAuth } from "../lib/AuthContext";
import { useTheme } from "../hooks/useTheme";
import { useIsMobile } from "../hooks/useIsMobile";
import { GENRE_LIST } from "../utils/genres";
import {
  destinationsElsewhere,
  fillDestinations,
  resetDestinations,
  withDownloadFolder,
} from "../utils/downloadDestinations";
import {
  SORTABLE_TABS,
  TABS,
  type SortableTab,
  type TabId,
} from "../utils/tabs";
import {
  resetPrefs,
  usePrefs,
  writePrefs,
  type SortKey,
} from "../utils/userPrefs";
import { SORT_OPTIONS } from "../components/FilterBar";
import FtpTlsFields from "../components/FtpTlsFields";
import DangerZone from "../features/reset/DangerZone";
import LibraryMaintenance from "../features/maintenance/LibraryMaintenance";
import AppUpdatesSection from "../features/updates/AppUpdatesSection";
import { TelegramBotGuide } from "../features/uploads/TelegramBotGuide";
import TelegramSetupWizard from "../features/notifications/TelegramSetupWizard";
import WebBackupControls from "../features/backups/WebBackupControls";
import PeticionesSettings from "../features/peticiones/PeticionesSettings";
import { announcePeticionesAccountChange } from "../features/peticiones/usePeticionesAccount";
import {
  SETTINGS_GROUPS,
  SettingsNavContext,
  isSettingsGroupId,
  readStoredGroup,
  storeGroup,
  useSettingsSectionVisibility,
  type SettingsGroupId,
} from "../features/settings/settingsNav";
import ApiKeysGuideLink from "../components/ApiKeysGuideLink";
import SettingsNavMenu, {
  type SettingsIndexEntry,
} from "../features/settings/SettingsNavMenu";
import FtpPermissionsPanel, {
  FTP_CONFIG_SAVED_EVENT,
} from "../components/FtpPermissionsPanel";
import {
  CANONICAL_ORDER,
  parseRatingOrder,
  ratingLabel,
  ratingOrderToCsv,
  setRatingOrder,
  type RatingSource,
} from "../lib/ratingSource";

interface Config {
  ftp_host: string;
  ftp_port: number;
  ftp_user: string;
  ftp_pass: string;
  ftp_root: string;
  ftp_tls?: boolean;
  ftp_tls_accept_invalid_certs?: boolean;
  tmdb_api_key: string;
  default_language: "es" | "en";
  download_folder: string;
  folder_types: string;
  max_concurrent_downloads: number;
  emby_url: string;
  emby_api_key: string;
  plex_url: string;
  plex_token: string;
  auto_check_updates: boolean;
  updater_endpoint: string;
  updater_pubkey: string;
  movie_destination: string;
  tv_destination: string;
  documentary_destination: string;
  alphabetical_subfolders: boolean;
  genre_destinations: string; // JSON: GenreDestRule[]
  close_to_tray: boolean;
  telegram_mark_4k: boolean;
  telegram_season_finale: boolean;
  telegram_bot_token: string;
  telegram_chat_id: string;
  omdb_api_key: string;
  tvdb_api_key: string;
  rating_source_order: string;
  peticiones_url: string;
}

const DEST_LABELS = {
  movie_destination: "settings.movies",
  tv_destination: "settings.tvShows",
  documentary_destination: "settings.documentaries",
} as const;

interface GenreDestRule {
  id: string;
  label: string;
  genre_ids: number[];
  destination: string;
  media_types: Array<"movie" | "tv" | "documentary" | "all">;
}

interface WebGuiConfig {
  enabled: boolean;
  host: string;
  port: number;
  exposed_port: number | null;
  app_url: string;
  otp_enabled: boolean;
  smtp_host: string;
  smtp_port: number;
  smtp_tls_mode: string;
  smtp_user: string;
  smtp_pass: string;
  smtp_from: string;
  pwa_name: string;
  pwa_short_name: string;
  pwa_enabled: boolean;
}

type ConnectionState = "idle" | "testing" | "ok" | "error";

interface TelegramSub {
  user_id: number;
  telegram_bot_token: string;
  telegram_chat_id: string;
  notify_new_content: boolean;
  notify_downloads: boolean;
  created_at: string;
}

type NotifLinkState = "unlinked" | "linked";

const inputStyle = formInputStandard;

const selectStyle = formSelectStandard;

const fieldStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 6,
};

const labelStyle: React.CSSProperties = {
  fontSize: 12,
  fontWeight: 700,
  letterSpacing: "0.04em",
  textTransform: "uppercase",
  color: "var(--color-text-muted)",
};

const subtextStyle: React.CSSProperties = {
  fontSize: 12,
  lineHeight: 1.5,
  color: "var(--color-text-muted)",
};

/** Ajustes › Apariencia: per-device switch for the gold 4K poster badge. */
function Mark4kPostersRow({ language }: { language: AppLanguage }) {
  const mark4k = useMark4kPosters();
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 16,
        marginTop: 16,
        paddingTop: 14,
        borderTop:
          "1px solid color-mix(in srgb, var(--color-border) 70%, transparent)",
      }}
    >
      <div>
        <div
          style={{
            fontSize: 14,
            fontWeight: 600,
            color: "var(--color-text)",
            marginBottom: 2,
          }}
        >
          {t(language, "settings.mark4kPosters")}
        </div>
        <div style={subtextStyle}>{t(language, "settings.mark4kPostersDesc")}</div>
      </div>
      <Toggle
        label={t(language, "settings.mark4kPosters")}
        checked={mark4k}
        onChange={setMark4kPosters}
      />
    </div>
  );
}



const sectionCardStyle: React.CSSProperties = {
  borderRadius: "var(--radius-lg)",
  border: "1px solid color-mix(in srgb, var(--color-border) 76%, transparent)",
  background:
    "linear-gradient(180deg, color-mix(in srgb, var(--color-surface) 96%, transparent), color-mix(in srgb, var(--color-surface-2) 92%, transparent))",
  boxShadow:
    "0 14px 30px color-mix(in srgb, black 16%, transparent), inset 0 1px 0 color-mix(in srgb, white 4%, transparent)",
  padding: "1rem",
};

const ghostBtn: React.CSSProperties = {
  padding: "9px 14px",
  borderRadius: "var(--radius-full)",
  border: "1px solid color-mix(in srgb, var(--color-border) 80%, transparent)",
  background: "color-mix(in srgb, var(--color-surface) 88%, transparent)",
  color: "var(--color-text-muted)",
  cursor: "pointer",
  fontSize: 13,
  fontWeight: 600,
  display: "inline-flex",
  alignItems: "center",
  gap: 8,
};

const primaryBtn: React.CSSProperties = {
  ...ghostBtn,
  border: "none",
  background: "var(--color-primary)",
  color: "#fff",
};

const footerBtnBase: React.CSSProperties = {
  ...ghostBtn,
  minHeight: 40,
  justifyContent: "center",
  whiteSpace: "nowrap",
  transition: "background 0.15s ease, border-color 0.15s ease",
};

const footerSecondaryBtn: React.CSSProperties = {
  ...footerBtnBase,
  border:
    "1px solid color-mix(in srgb, var(--color-primary) 55%, var(--color-border))",
  background: "color-mix(in srgb, var(--color-primary) 10%, transparent)",
  color: "var(--color-text)",
};

const footerPrimaryBtn: React.CSSProperties = {
  ...footerBtnBase,
  border: "1px solid var(--color-primary)",
  background: "var(--color-primary)",
  color: "#fff",
};

const successBtn: React.CSSProperties = {
  ...ghostBtn,
  border: "none",
  background: "var(--color-success)",
  color: "#fff",
};

function StatusPill({ state, text }: { state: ConnectionState; text: string }) {
  if (state === "idle") return null;
  const color =
    state === "ok"
      ? "var(--color-success)"
      : state === "error"
        ? "var(--color-danger)"
        : "var(--color-primary)";
  const background =
    state === "ok"
      ? "color-mix(in srgb, var(--color-success) 16%, transparent)"
      : state === "error"
        ? "color-mix(in srgb, var(--color-danger) 16%, transparent)"
        : "color-mix(in srgb, var(--color-primary) 16%, transparent)";

  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        padding: "0.38rem 0.65rem",
        borderRadius: "var(--radius-full)",
        background,
        color,
        fontSize: 12,
        fontWeight: 700,
      }}
    >
      <span
        style={{
          width: 6,
          height: 6,
          borderRadius: 999,
          background: "currentColor",
        }}
      />
      {text}
    </span>
  );
}

const SECTION_OPEN_EVENT = "boxteam:settings-open-section";

function SectionCard({
  icon: Icon,
  title,
  description,
  children,
  defaultOpen = true,
  anchor,
  group,
  keywords,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
  /** Stable handle so other screens can deep-link to this section. */
  anchor?: string;
  /** Block of the Settings menu this card belongs to. */
  group: SettingsGroupId;
  /** Extra words the Settings search should match (field names, synonyms). */
  keywords?: string;
}) {
  const [openState, setOpen] = useState(defaultOpen);
  const { visible, forceOpen } = useSettingsSectionVisibility(
    group,
    title,
    description,
    keywords,
  );
  const open = openState || forceOpen;
  const sectionId = `settings-section-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  // The index chips at the top of Settings dispatch this event so a
  // collapsed section opens before it's scrolled into view.
  useEffect(() => {
    const onOpen = (event: Event) => {
      if ((event as CustomEvent<string>).detail === sectionId) setOpen(true);
    };
    window.addEventListener(SECTION_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(SECTION_OPEN_EVENT, onOpen);
  }, [sectionId]);
  return (
    <section
      id={sectionId}
      data-settings-section={title}
      data-settings-anchor={anchor}
      data-settings-group={group}
      hidden={!visible}
      style={{
        ...sectionCardStyle,
        scrollMarginTop: 12,
        display: visible ? undefined : "none",
      }}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        style={{
          display: "flex",
          alignItems: "flex-start",
          gap: 12,
          marginBottom: open ? 14 : 0,
          background: "none",
          border: "none",
          cursor: "pointer",
          padding: 0,
          width: "100%",
          textAlign: "left",
        }}
      >
        <div
          style={{
            width: 38,
            height: 38,
            borderRadius: 12,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: "var(--color-primary)",
            background:
              "color-mix(in srgb, var(--color-primary) 16%, transparent)",
            flexShrink: 0,
          }}
        >
          <Icon size={18} strokeWidth={2.1} aria-hidden="true" />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div
            style={{
              fontSize: 15,
              fontWeight: 700,
              color: "var(--color-text)",
              marginBottom: 2,
            }}
          >
            {title}
          </div>
          <div style={subtextStyle}>{description}</div>
        </div>
        <div
          style={{
            flexShrink: 0,
            color: "var(--color-text-muted)",
            transform: open ? "rotate(0deg)" : "rotate(-90deg)",
            transition: "transform 0.15s ease",
            alignSelf: "center",
          }}
        >
          <AppIcon name="chevron-down" size={16} />
        </div>
      </button>
      {open && visible && children}
    </section>
  );
}

/** Wraps a block that brings its own card (Zona de peligro) so it takes
 *  part in the Settings menu and search like a SectionCard. */
function SettingsSlot({
  title,
  description,
  keywords,
  group,
  children,
}: {
  title: string;
  description: string;
  keywords?: string;
  group: SettingsGroupId;
  children: React.ReactNode;
}) {
  const { visible } = useSettingsSectionVisibility(
    group,
    title,
    description,
    keywords,
  );
  const id = `settings-section-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return (
    <div
      id={id}
      data-settings-section={title}
      data-settings-group={group}
      hidden={!visible}
      style={{ display: visible ? undefined : "none", scrollMarginTop: 12 }}
    >
      {visible && children}
    </div>
  );
}

// ── Quality Profiles Section ──────────────────────────────────────────────────
// ProfileEditor + form helpers live in ../features/watchlist/ProfileEditor.tsx
// so the watchlist add flow can reuse them when no profile exists yet.

function PreferencesSection({ language }: { language: AppLanguage }) {
  const prefs = usePrefs();
  const sortableTabIds: SortableTab[] = SORTABLE_TABS;
  const tabLabel = (id: TabId) => {
    const def = TABS.find((tab) => tab.id === id);
    return def ? t(language, def.labelKey as never) : id;
  };

  const pillButton = (active: boolean): React.CSSProperties => ({
    padding: "9px 18px",
    borderRadius: "var(--radius-full)",
    border: active
      ? "1px solid var(--color-primary)"
      : "1px solid color-mix(in srgb, var(--color-border) 80%, transparent)",
    background: active
      ? "color-mix(in srgb, var(--color-primary) 18%, transparent)"
      : "color-mix(in srgb, var(--color-surface-2) 84%, transparent)",
    color: active ? "var(--color-primary)" : "var(--color-text-muted)",
    cursor: "pointer",
    fontSize: 13,
    fontWeight: active ? 700 : 600,
    fontFamily: "inherit",
    transition:
      "background 0.15s ease, color 0.15s ease, border-color 0.15s ease",
  });

  return (
    <SectionCard
      group="general"
      keywords="pestaña inicial orden vista predeterminada tráiler trailer youtube default tab sort view"
      icon={SlidersHorizontal}
      title={t(language, "settings.preferencesTitle")}
      description={t(language, "settings.preferencesDescription")}
      defaultOpen={false}
    >
      <div style={{ display: "grid", gap: 18 }}>
        <div style={fieldStyle}>
          <label style={labelStyle} htmlFor="settings-field-1">{t(language, "settings.defaultTab")}</label>
          <select
            id="settings-field-1"
            style={selectStyle}
            value={prefs.defaultTab}
            onChange={(e) =>
              writePrefs({ defaultTab: e.target.value as TabId })
            }
          >
            {TABS.map((tab) => (
              <option key={tab.id} value={tab.id}>
                {t(language, tab.labelKey as never)}
              </option>
            ))}
          </select>
        </div>

        <div style={fieldStyle}>
          <label style={labelStyle}>
            {t(language, "settings.defaultSort")}
          </label>
          <div
            style={{
              display: "grid",
              gridTemplateColumns:
                "repeat(auto-fit, minmax(200px, 1fr))",
              gap: 10,
            }}
          >
            {sortableTabIds.map((tab) => (
              <div
                key={tab}
                style={{ display: "flex", flexDirection: "column", gap: 4 }}
              >
                <span style={{ ...subtextStyle, fontWeight: 600 }}>
                  {tabLabel(tab)}
                </span>
                <select
                  style={selectStyle}
                  value={prefs.defaultSort[tab]}
                  onChange={(e) =>
                    writePrefs({
                      defaultSort: { [tab]: e.target.value as SortKey } as Record<
                        SortableTab,
                        SortKey
                      >,
                    })
                  }
                >
                  {SORT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {t(language, opt.labelKey)}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
        </div>

        <div style={fieldStyle}>
          <label style={labelStyle}>
            {t(language, "settings.defaultMovieView")}
          </label>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            {(["grouped", "files"] as const).map((mode) => {
              const active = prefs.defaultMovieView === mode;
              const label =
                mode === "grouped"
                  ? t(language, "settings.movieViewGrouped")
                  : t(language, "settings.movieViewFiles");
              return (
                <button
                  key={mode}
                  type="button"
                  onClick={() => writePrefs({ defaultMovieView: mode })}
                  style={pillButton(active)}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        <div style={fieldStyle}>
          <label style={labelStyle}>
            {t(language, "settings.defaultTvView")}
          </label>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            {(["shows", "episodes"] as const).map((mode) => {
              const active = prefs.defaultTvView === mode;
              const label =
                mode === "shows"
                  ? t(language, "settings.tvViewShows")
                  : t(language, "settings.tvViewEpisodes");
              return (
                <button
                  key={mode}
                  type="button"
                  onClick={() => writePrefs({ defaultTvView: mode })}
                  style={pillButton(active)}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 16,
          }}
        >
          <div style={{ display: "grid", gap: 4 }}>
            <span style={labelStyle}>{t(language, "settings.showTrailers")}</span>
            <span style={subtextStyle}>{t(language, "settings.showTrailersHint")}</span>
          </div>
          <Toggle
            label={t(language, "settings.showTrailers")}
            checked={prefs.showTrailers}
            onChange={(showTrailers) => writePrefs({ showTrailers })}
          />
        </div>

        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button
            type="button"
            onClick={() => resetPrefs()}
            style={{
              background: "none",
              border: "none",
              color: "var(--color-text-muted)",
              fontSize: 12.5,
              fontWeight: 600,
              cursor: "pointer",
              padding: "4px 6px",
              textDecoration: "underline",
              fontFamily: "inherit",
            }}
          >
            {t(language, "settings.resetDefaults")}
          </button>
        </div>
      </div>
    </SectionCard>
  );
}

function QualityProfilesSection({ language }: { language: AppLanguage }) {
  const { profiles, createProfile, updateProfile, deleteProfile } =
    useQualityProfiles();
  const [editing, setEditing] = useState<QualityProfile | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<ProfileFormState>(emptyForm());
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<number | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);

  const startCreate = () => {
    setForm(emptyForm());
    setCreating(true);
    setEditing(null);
  };

  const startEdit = (p: QualityProfile) => {
    setForm(profileToForm(p));
    setEditing(p);
    setCreating(false);
  };

  const cancel = () => {
    setCreating(false);
    setEditing(null);
    setConfirmDelete(null);
  };

  const save = async () => {
    if (!form.name.trim()) return;
    setSaving(true);
    try {
      if (creating) {
        await createProfile(formToParams(form));
        setCreating(false);
      } else if (editing) {
        await updateProfile({ id: editing.id, ...formToParams(form) });
        setEditing(null);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: number) => {
    setConfirmDelete(null);
    setDeleting(id);
    try {
      await deleteProfile(id);
    } finally {
      setDeleting(null);
      setConfirmDelete(null);
    }
  };

  return (
    <SectionCard
      group="library"
      keywords="calidad resolucion codec 4k hdr seguimiento descarga automatica quality profile"
      icon={Gauge}
      title={t(language, "qualityProfile.title")}
      description={t(language, "qualityProfile.description")}
      defaultOpen={false}
    >
      {/* Profile list */}
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 8,
          marginBottom: 12,
        }}
      >
        {profiles.map((p) => (
          <div
            key={p.id}
            style={{
              display: "flex",
              // On a phone the buttons drop under a long profile name
              // instead of squeezing it onto several lines.
              flexWrap: "wrap",
              alignItems: "center",
              gap: 10,
              padding: "8px 12px",
              background: "var(--color-surface-2)",
              borderRadius: "var(--radius)",
              border:
                editing?.id === p.id
                  ? "1px solid var(--color-primary)"
                  : "1px solid transparent",
            }}
          >
            <div style={{ flex: "1 1 auto", minWidth: 0 }}>
              <div
                style={{
                  fontWeight: 600,
                  fontSize: 13,
                  color: "var(--color-text)",
                }}
              >
                {p.name}
              </div>
              <div
                style={{
                  fontSize: 11,
                  color: "var(--color-text-muted)",
                  marginTop: 2,
                }}
              >
                {[
                  p.min_resolution ? `≥${p.min_resolution}` : null,
                  p.prefer_hdr ? "HDR" : null,
                  p.min_size_gb ? `≥${p.min_size_gb}GB` : null,
                  p.max_size_gb ? `≤${p.max_size_gb}GB` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            </div>
            <div style={{ display: "flex", gap: 8, flexShrink: 0, marginLeft: "auto" }}>
              <button
                type="button"
                onClick={() => startEdit(p)}
                style={{
                  background: "transparent",
                  border: "1px solid var(--color-border)",
                  borderRadius: "var(--radius)",
                  color: "var(--color-text-muted)",
                  padding: "3px 10px",
                  cursor: "pointer",
                  fontSize: 12,
                  whiteSpace: "nowrap",
                }}
              >
                {t(language, "qualityProfile.edit")}
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(p.id)}
                disabled={deleting === p.id}
                style={{
                  background:
                    confirmDelete === p.id
                      ? "var(--color-danger)"
                      : "transparent",
                  border: `1px solid ${confirmDelete === p.id ? "var(--color-danger)" : "var(--color-border)"}`,
                  borderRadius: "var(--radius)",
                  color: confirmDelete === p.id ? "#fff" : "var(--color-danger)",
                  padding: "3px 10px",
                  cursor: "pointer",
                  fontSize: 12,
                  whiteSpace: "nowrap",
                  transition: "background 0.15s ease",
                }}
              >
                {deleting === p.id ? "…" : t(language, "qualityProfile.delete")}
              </button>
            </div>
          </div>
        ))}
      </div>

      <ConfirmDialog
        open={confirmDelete !== null}
        title={language === "es" ? "Borrar el perfil de calidad" : "Delete the quality profile"}
        description={
          language === "es"
            ? `Se borrará «${profiles.find((x) => x.id === confirmDelete)?.name ?? ""}». Los títulos en seguimiento que lo usan se quedan sin perfil.`
            : `"${profiles.find((x) => x.id === confirmDelete)?.name ?? ""}" will be deleted. Followed titles using it lose their profile.`
        }
        confirmLabel={language === "es" ? "Borrar" : "Delete"}
        cancelLabel={language === "es" ? "Cancelar" : "Cancel"}
        onCancel={() => setConfirmDelete(null)}
        onConfirm={() => {
          if (confirmDelete !== null) void handleDelete(confirmDelete);
        }}
      />

      {/* Inline editor */}
      {(creating || editing) && (
        <div
          style={{
            padding: 14,
            background: "var(--color-surface-2)",
            borderRadius: "var(--radius-lg)",
            border: "1px solid var(--color-border)",
            marginBottom: 12,
          }}
        >
          <div
            style={{
              fontWeight: 600,
              fontSize: 13,
              color: "var(--color-text)",
              marginBottom: 12,
            }}
          >
            {creating
              ? t(language, "qualityProfile.newProfile")
              : `${t(language, "qualityProfile.edit")}: ${editing?.name}`}
          </div>
          <ProfileEditor form={form} onChange={setForm} language={language} />
          <div
            style={{
              display: "flex",
              gap: 8,
              marginTop: 14,
              justifyContent: "flex-end",
            }}
          >
            <button
              type="button"
              onClick={cancel}
              style={{
                background: "transparent",
                border: "1px solid var(--color-border)",
                borderRadius: "var(--radius)",
                color: "var(--color-text-muted)",
                padding: "6px 14px",
                cursor: "pointer",
                fontSize: 13,
              }}
            >
              {t(language, "qualityProfile.cancel")}
            </button>
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving || !form.name.trim()}
              style={{
                background: "var(--color-primary)",
                border: "none",
                borderRadius: "var(--radius)",
                color: "#fff",
                padding: "6px 14px",
                cursor: "pointer",
                fontSize: 13,
                fontWeight: 500,
              }}
            >
              {saving ? "…" : t(language, "qualityProfile.save")}
            </button>
          </div>
        </div>
      )}

      {/* Create button */}
      {!creating && !editing && (
        <button
          type="button"
          onClick={startCreate}
          style={{
            background: "var(--color-primary)",
            border: "none",
            borderRadius: "var(--radius)",
            color: "#fff",
            padding: "7px 14px",
            cursor: "pointer",
            fontSize: 13,
            fontWeight: 500,
          }}
        >
          + {t(language, "qualityProfile.newProfile")}
        </button>
      )}
    </SectionCard>
  );
}

export default function Settings({
  language,
  onClose,
  onLibraryReset,
  canUpload = false,
  focusSection = null,
  uploadQueueMode,
  onUploadQueueModeChange,
}: {
  language: AppLanguage;
  onClose: () => void;
  /** Upload queue mode. Both are left out where uploads can't be steered
   *  (web users who aren't admins), which hides the switch. */
  uploadQueueMode?: boolean;
  onUploadQueueModeChange?: (on: boolean) => void;
  /** FTP write probe passed: shows the Telegram bot setup guide. */
  canUpload?: boolean;
  /** Section to open and scroll to on mount. */
  focusSection?: "telegram" | "peticiones" | null;
  /** Library wiped from the danger zone: clear the grid and re-index. */
  onLibraryReset?: () => void;
}) {
  const { theme, setTheme } = useTheme();
  const { user } = useAuth();
  // Desktop is the trusted local owner; on web, admins/editors can edit settings.
  // (FTP write permission is unrelated — it only gates the upload tab in Library.)
  const canWrite =
    isTauri() ||
    Boolean(user && (user.role === "admin" || user.role === "editor"));
  // The announcement-channel checks are admin-only on the web API, like the
  // other connection tests.
  const canConfigureChannel =
    isTauri() || Boolean(user && user.role === "admin");
  const [form, setForm] = useState<Config | null>(null);
  // Snapshot of the last loaded/saved config. The save bar only appears
  // while `form` differs from it.
  const [savedForm, setSavedForm] = useState<Config | null>(null);
  const changedFields = useMemo(() => {
    if (!form || !savedForm) return 0;
    const keys = new Set([...Object.keys(form), ...Object.keys(savedForm)]);
    let count = 0;
    for (const key of keys) {
      const a = (form as unknown as Record<string, unknown>)[key];
      const b = (savedForm as unknown as Record<string, unknown>)[key];
      if (JSON.stringify(a ?? null) !== JSON.stringify(b ?? null)) count += 1;
    }
    return count;
  }, [form, savedForm]);
  const isDirty = changedFields > 0;

  const panelRef = useRef<HTMLDivElement | null>(null);
  const [sectionIndex, setSectionIndex] = useState<SettingsIndexEntry[]>([]);
  // Settings menu: which block is shown, and the search text (which, when
  // set, shows matching sections from every block instead).
  const [activeGroup, setActiveGroupState] = useState<SettingsGroupId>(
    () =>
      (focusSection === "telegram"
        ? "notifications"
        : focusSection === "peticiones"
          ? "connection"
          : readStoredGroup()) ?? "general",
  );
  const [settingsQuery, setSettingsQuery] = useState("");
  const setActiveGroup = (group: SettingsGroupId) => {
    setActiveGroupState(group);
    storeGroup(group);
    setSettingsQuery("");
    panelRef.current?.scrollTo({ top: 0 });
  };
  // Re-read the rendered sections after every render; only update state when
  // the list actually changed so this can't loop. Built from the DOM because
  // which sections render depends on platform and role.
  useEffect(() => {
    const nodes = panelRef.current?.querySelectorAll<HTMLElement>(
      "[data-settings-section]",
    );
    const next: SettingsIndexEntry[] = Array.from(nodes ?? []).flatMap(
      (node) => {
        const group = node.dataset.settingsGroup;
        if (!isSettingsGroupId(group)) return [];
        return [
          {
            id: node.id,
            title: node.dataset.settingsSection ?? "",
            group,
            hidden: node.hidden,
          },
        ];
      },
    );
    setSectionIndex((prev) =>
      JSON.stringify(prev) === JSON.stringify(next) ? prev : next,
    );
  });
  const jumpToSection = (id: string) => {
    // Switch to the section's block first (and drop any search) so it is
    // on screen, then open it and scroll once React has rendered it.
    const group = document.getElementById(id)?.dataset.settingsGroup;
    if (isSettingsGroupId(group) && (group !== activeGroup || settingsQuery)) {
      setActiveGroupState(group);
      storeGroup(group);
      setSettingsQuery("");
    }
    window.dispatchEvent(new CustomEvent(SECTION_OPEN_EVENT, { detail: id }));
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        document
          .getElementById(id)
          ?.scrollIntoView({ behavior: "smooth", block: "start" });
      }),
    );
  };
  const searchingSettings = settingsQuery.trim().length > 0;
  const activeGroupDef =
    SETTINGS_GROUPS.find((group) => group.id === activeGroup) ??
    SETTINGS_GROUPS[0];
  const noSearchResults =
    searchingSettings &&
    sectionIndex.length > 0 &&
    sectionIndex.every((entry) => entry.hidden);
  const [ftpStatus, setFtpStatus] = useState<ConnectionState>("idle");
  const [ftpError, setFtpError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [rawList, setRawList] = useState<string[] | null>(null);
  const [loadingRaw, setLoadingRaw] = useState(false);
  const [rootDirs, setRootDirs] = useState<string[] | null>(null);
  const [loadingDirs, setLoadingDirs] = useState(false);
  const [rootDirsError, setRootDirsError] = useState("");
  const [embyStatus, setEmbyStatus] = useState<ConnectionState>("idle");
  const [embyMsg, setEmbyMsg] = useState("");
  const [plexStatus, setPlexStatus] = useState<ConnectionState>("idle");
  const [plexMsg, setPlexMsg] = useState("");
  const [tmdbTestStatus, setTmdbTestStatus] = useState<ConnectionState>("idle");
  const [omdbTestStatus, setOmdbTestStatus] = useState<ConnectionState>("idle");
  const [tvdbTestStatus, setTvdbTestStatus] = useState<ConnectionState>("idle");
  // Background ratings refresh — state survives Settings unmount via a
  // module-level store so reopening Settings mid-job shows live progress.
  const ratingsRefresh = useRatingsRefresh();
  const ratingsRefreshState = ratingsRefresh.state;
  const ratingsRefreshMsg =
    ratingsRefresh.state === "running"
      ? `${t(language, "settings.refreshRatingsRunning")} (${ratingsRefresh.done}/${ratingsRefresh.total})`
      : ratingsRefresh.state === "done"
        ? ratingsRefresh.total === 0
          ? t(language, "settings.refreshRatingsUpToDate")
          : t(language, "settings.refreshRatingsDone").replace(
              "{count}",
              String(ratingsRefresh.total),
            )
        : ratingsRefresh.message;

  // Personal subscription state
  const [notifTab, setNotifTab] = useState<"bot" | "personal">("bot");
  const [showBotGuide, setShowBotGuide] = useState(false);
  const [personalSub, setPersonalSub] = useState<TelegramSub | null>(null);
  const [notifLinkState, setNotifLinkState] =
    useState<NotifLinkState>("unlinked");
  const [personalBotToken, setPersonalBotToken] = useState("");
  const [notifLinkStatus, setNotifLinkStatus] = useState<
    "idle" | "linking" | "error"
  >("idle");
  const [notifLinkMsg, setNotifLinkMsg] = useState("");
  const [backupMessage, setBackupMessage] = useState("");
  const [backupError, setBackupError] = useState("");
  const [backupBusy, setBackupBusy] = useState(false);

  // Storage section state
  const [dbDir, setDbDir] = useState<string>("");
  const [isPortable, setIsPortable] = useState(false);
  const [storageError, setStorageError] = useState("");
  const [storageBusy, setStorageBusy] = useState(false);
  const [storageNeedsRestart, setStorageNeedsRestart] = useState(false);

  const [webGuiConfig, setWebGuiConfig] = useState<WebGuiConfig | null>(null);
  const [webGuiSaving, setWebGuiSaving] = useState(false);
  const [webGuiSaved, setWebGuiSaved] = useState(false);
  const [smtpTesting, setSmtpTesting] = useState(false);
  const [smtpTestResult, setSmtpTestResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const [webGuiInitBusy, setWebGuiInitBusy] = useState(false);
  const [webGuiMessage, setWebGuiMessage] = useState("");
  const [webGuiError, setWebGuiError] = useState("");
  const [appVersion, setAppVersion] = useState<string>(
    import.meta.env.VITE_APP_VERSION || "0.0.0",
  );
  const webGuiSavedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const webMode = !isTauri();
  const isMobile = useIsMobile();
  // Responsive 2-column grid: 2 cols on desktop, 1 col on mobile
  const c2 = isMobile ? "1fr" : "repeat(2, minmax(0, 1fr))";

  useEffect(() => {
    if (!isTauri()) {
      fetch(`${apiBase}/server-info`)
        .then((r) => r.json())
        .then((info) => {
          if (info.version) setAppVersion(info.version);
        })
        .catch(() => {});
    }
  }, []);

  useEffect(() => {
    getConfig<Config>()
      .then((cfg) => {
        const normalized: Config = {
          ...fillDestinations(cfg),
          alphabetical_subfolders: cfg.alphabetical_subfolders ?? true,
          genre_destinations: cfg.genre_destinations ?? "[]",
          close_to_tray: cfg.close_to_tray ?? true,
          telegram_mark_4k: cfg.telegram_mark_4k ?? true,
          telegram_season_finale: cfg.telegram_season_finale ?? true,
        };
        setForm(normalized);
        setSavedForm(normalized);
      })
      .catch(console.error);
  }, []);

  useEffect(() => {
    call<WebGuiConfig>("get_webgui_config")
      .then(setWebGuiConfig)
      .catch(console.error);
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    import("@tauri-apps/api/app")
      .then(({ getVersion }) => getVersion())
      .then((version) => setAppVersion(version))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    import("@tauri-apps/api/core").then(({ invoke }) => {
      invoke<string>("get_db_path")
        .then(setDbDir)
        .catch(() => {});
      invoke<boolean>("is_portable_mode")
        .then(setIsPortable)
        .catch(() => {});
    });
  }, []);

  // Load personal Telegram subscription
  useEffect(() => {
    call<TelegramSub | null>("get_telegram_sub")
      .then((sub) => {
        if (sub) {
          setPersonalSub(sub);
          setNotifLinkState("linked");
        }
      })
      .catch(() => {});
  }, []);

  // Non-admin users go straight to personal tab
  useEffect(() => {
    if (!canWrite) setNotifTab("personal");
  }, [canWrite]);

  // Deep link (Uploads tab → "Abrir Ajustes de Telegram"): once the form has
  // rendered, open the Notifications card on the announcement-channel tab.
  const focusedRef = useRef(false);
  const formReady = form !== null;
  useEffect(() => {
    if (!focusSection || !formReady || focusedRef.current) return;
    focusedRef.current = true;
    if (focusSection === "telegram" && canWrite) setNotifTab("bot");
    const id = panelRef.current?.querySelector<HTMLElement>(
      `[data-settings-anchor="${focusSection}"]`,
    )?.id;
    if (id) jumpToSection(id);
    // One-shot (ref): jumpToSection is recreated on every render.
  }, [focusSection, formReady, canWrite]);


  const changeDbPath = async () => {
    if (!isTauri()) return;
    setStorageError("");
    setStorageBusy(true);
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({ directory: true, multiple: false });
      if (typeof selected !== "string" || !selected) return;
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("set_db_path", { dir: selected });
      setDbDir(selected);
      setStorageNeedsRestart(true);
    } catch (err: unknown) {
      setStorageError(String(err));
    } finally {
      setStorageBusy(false);
    }
  };

  const resetDbPath = async () => {
    if (!isTauri()) return;
    setStorageError("");
    setStorageBusy(true);
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("reset_db_path");
      setStorageNeedsRestart(true);
    } catch (err: unknown) {
      setStorageError(String(err));
    } finally {
      setStorageBusy(false);
    }
  };

  const quitApp = async () => {
    if (!isTauri()) return;
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("quit_app").catch(() => {});
  };

  const saveWebGuiConfig = async () => {
    if (!webGuiConfig) return;
    setWebGuiSaving(true);
    setWebGuiError("");
    try {
      await call("save_webgui_config", { config: webGuiConfig });
      setWebGuiSaved(true);
      setWebGuiMessage(t(language, "settings.webInterfaceSaved"));
      if (webGuiSavedTimer.current) clearTimeout(webGuiSavedTimer.current);
      webGuiSavedTimer.current = setTimeout(() => setWebGuiSaved(false), 3000);
    } catch (e) {
      setWebGuiError(
        e instanceof Error
          ? e.message
          : t(language, "settings.webInterfaceErrorSave"),
      );
      console.error("Failed to save WebGUI config:", e);
    } finally {
      setWebGuiSaving(false);
    }
  };

  const saveAndInitWebGui = async () => {
    if (!webGuiConfig) return;
    setWebGuiInitBusy(true);
    setWebGuiError("");
    try {
      await call("save_webgui_config", { config: webGuiConfig });
      if (!webMode) {
        const { invoke } = await import("@tauri-apps/api/core");
        await invoke("init_webgui_now");
      }
      setWebGuiSaved(true);
      setWebGuiMessage(
        webMode
          ? t(language, "settings.webInterfaceSavedWeb")
          : t(language, "settings.webInterfaceInitialized"),
      );
      if (webGuiSavedTimer.current) clearTimeout(webGuiSavedTimer.current);
      webGuiSavedTimer.current = setTimeout(() => setWebGuiSaved(false), 3000);
    } catch (e) {
      setWebGuiError(
        e instanceof Error
          ? e.message
          : t(language, "settings.webInterfaceErrorInit"),
      );
      console.error("Failed to initialize WebGUI:", e);
    } finally {
      setWebGuiInitBusy(false);
    }
  };

  if (!form) {
    // Same footprint as the loaded page (title + menu + cards) so nothing
    // jumps when the config arrives.
    return (
      <div
        aria-busy="true"
        style={{
          height: "100%",
          width: "100%",
          background: "var(--color-bg)",
          padding: isMobile ? "16px 14px" : "18px 24px",
          display: "flex",
          flexDirection: "column",
          gap: 16,
        }}
      >
        <div
          role="status"
          aria-live="polite"
          style={{ fontSize: 13, color: "var(--color-text-muted)" }}
        >
          {t(language, "startup.loadingSettings")}
        </div>
        <div style={{ display: "flex", gap: 24, flex: 1, minHeight: 0 }}>
          {!isMobile && (
            <div style={{ width: 220, display: "grid", gap: 10, alignContent: "start" }}>
              <div className="skeleton" style={{ height: 36 }} />
              {[0, 1, 2, 3, 4].map((i) => (
                <div key={i} className="skeleton" style={{ height: 30, width: `${70 + (i % 3) * 10}%` }} />
              ))}
            </div>
          )}
          <div style={{ flex: 1, display: "grid", gap: 14, alignContent: "start" }}>
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                className="skeleton"
                style={{ height: i === 0 ? 220 : 76, borderRadius: "var(--radius-lg)" }}
              />
            ))}
          </div>
        </div>
      </div>
    );
  }

  const folderTypes: Record<string, string> = parseFolderTypes(
    form.folder_types,
  );

  const setFolderType = (dir: string, type: string) => {
    const next = { ...folderTypes };
    if (!type) delete next[dir];
    else next[dir] = type;
    setForm((current) =>
      current ? { ...current, folder_types: JSON.stringify(next) } : current,
    );
  };

  const set =
    (key: keyof Config) =>
    (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
      setForm((current) =>
        current
          ? ({
              ...current,
              [key]:
                key === "ftp_port"
                  ? Number(event.target.value)
                  : event.target.value,
            } as Config)
          : current,
      );

  const testApiKey = async (
    command: "test_tmdb_key" | "test_omdb_key" | "test_tvdb_key",
    apiKey: string,
    setStatus: (s: ConnectionState) => void,
  ) => {
    setStatus("testing");
    try {
      const ok = await call<boolean>(command, { apiKey });
      setStatus(ok ? "ok" : "error");
    } catch {
      setStatus("error");
    }
  };

  // Background-only: the Tauri command spawns the job and returns immediately.
  // Progress lands on the `ratingsRefresh` singleton via `ratings:*` events.
  // We just kick it off and let the live store update the UI — including
  // after the user closes/reopens Settings mid-job.
  const runRatingsRefresh = async () => {
    try {
      markRatingsRefreshRequested();
      await call<void>("refresh_all_ratings");
    } catch (error: unknown) {
      markRatingsRefreshError(String(error));
    }
  };

  const moveRatingSource = (source: RatingSource, direction: -1 | 1) => {
    setForm((current) => {
      if (!current) return current;
      const order = parseRatingOrder(current.rating_source_order);
      const idx = order.indexOf(source);
      const target = idx + direction;
      if (idx < 0 || target < 0 || target >= order.length) return current;
      [order[idx], order[target]] = [order[target], order[idx]];
      return { ...current, rating_source_order: ratingOrderToCsv(order) };
    });
  };

  const testFtp = async () => {
    setFtpStatus("testing");
    setFtpError("");
    try {
      await call("test_ftp_connection", {
        host: form.ftp_host,
        port: form.ftp_port,
        user: form.ftp_user,
        pass: form.ftp_pass,
        tls: Boolean(form.ftp_tls),
        tlsAcceptInvalidCerts: Boolean(form.ftp_tls_accept_invalid_certs),
      });
      setFtpStatus("ok");
    } catch (error: unknown) {
      setFtpError(String(error));
      setFtpStatus("error");
    }
  };

  const testEmby = async () => {
    setEmbyStatus("testing");
    setEmbyMsg("");
    try {
      const name = await call<string>("test_emby_connection", {
        url: form.emby_url,
        apiKey: form.emby_api_key,
      });
      setEmbyMsg(name);
      setEmbyStatus("ok");
    } catch (error: unknown) {
      setEmbyMsg(String(error));
      setEmbyStatus("error");
    }
  };

  const testPlex = async () => {
    setPlexStatus("testing");
    setPlexMsg("");
    try {
      const name = await call<string>("test_plex_connection", {
        url: form.plex_url,
        token: form.plex_token,
      });
      setPlexMsg(name);
      setPlexStatus("ok");
    } catch (error: unknown) {
      setPlexMsg(String(error));
      setPlexStatus("error");
    }
  };

  const handleLinkBot = async () => {
    setNotifLinkStatus("linking");
    setNotifLinkMsg("");
    try {
      const sub = await call<TelegramSub>("link_telegram_bot", {
        botToken: personalBotToken,
      });
      setPersonalSub(sub);
      setNotifLinkState("linked");
      setNotifLinkStatus("idle");
    } catch (error: unknown) {
      setNotifLinkMsg(String(error));
      setNotifLinkStatus("error");
    }
  };

  const handleUpdateSubPref = async (
    field: "notify_new_content" | "notify_downloads",
    value: boolean,
  ) => {
    if (!personalSub) return;
    const updated = { ...personalSub, [field]: value };
    setPersonalSub(updated);
    try {
      await call("update_telegram_sub", {
        notifyNewContent: updated.notify_new_content,
        notifyDownloads: updated.notify_downloads,
      });
    } catch {
      setPersonalSub(personalSub); // revert on error
    }
  };

  const handleRevokeSub = async () => {
    try {
      await call("revoke_telegram_sub");
      setPersonalSub(null);
      setNotifLinkState("unlinked");
      setPersonalBotToken("");
      setNotifLinkStatus("idle");
      setNotifLinkMsg("");
    } catch (error: unknown) {
      console.error(error);
    }
  };

  const saveConfig = async () => {
    setSaving(true);
    try {
      await call("save_config", { config: form });
      // The Peticiones tab shows or hides with the server URL.
      announcePeticionesAccountChange();
      await call("set_max_concurrent", {
        max: form.max_concurrent_downloads ?? 2,
      });
      invalidateConfig();
      // Re-probe FTP permissions (Settings panel + Library's Uploads gate).
      window.dispatchEvent(new CustomEvent(FTP_CONFIG_SAVED_EVENT));
      // Push the saved rating order into the live store so existing screens
      // (Library cards, detail panels) re-render with the new preference
      // without requiring a refresh.
      if (form.rating_source_order) {
        setRatingOrder(form.rating_source_order);
      }
      setSavedForm(form);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } finally {
      setSaving(false);
    }
  };

  const saveAndReindex = async () => {
    await saveConfig();
    call("start_indexing").catch(console.error);
    onClose();
  };

  const showRawList = async () => {
    if (!isTauri()) return;
    setLoadingRaw(true);
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("save_config", { config: form });
      const entries = await invoke<string[]>("ftp_list_raw");
      setRawList(entries);
    } catch (error: unknown) {
      setRawList([`Error: ${String(error)}`]);
    } finally {
      setLoadingRaw(false);
    }
  };

  const loadRootDirs = async () => {
    setLoadingDirs(true);
    setRootDirsError("");
    try {
      const dirs = await call<string[]>("ftp_list_root_dirs_preview", {
        host: form.ftp_host,
        port: form.ftp_port,
        user: form.ftp_user,
        pass: form.ftp_pass,
        root: form.ftp_root,
        tls: Boolean(form.ftp_tls),
        tlsAcceptInvalidCerts: Boolean(form.ftp_tls_accept_invalid_certs),
      });
      setRootDirs(dirs);
      setForm((current) =>
        current
          ? {
              ...current,
              folder_types: mergeInferredFolderTypes(
                current.folder_types,
                dirs,
              ),
            }
          : current,
      );
    } catch (error: unknown) {
      // Keep the saved assignments on screen: a failed listing must not look
      // like "no folders".
      setRootDirsError(String(error));
    } finally {
      setLoadingDirs(false);
    }
  };

  const exportBackup = async () => {
    if (!isTauri()) return;
    setBackupBusy(true);
    setBackupError("");
    setBackupMessage("");
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const { invoke } = await import("@tauri-apps/api/core");
      const selectedFolder = await open({
        directory: true,
        multiple: false,
      });
      if (typeof selectedFolder !== "string") return;
      const destination = `${selectedFolder.replace(/[\\/]$/, "")}/boxteam-library-backup.db`;
      await invoke("export_library_backup", { destinationPath: destination });
      setBackupMessage(t(language, "settings.backupExportSuccess"));
    } catch (error: unknown) {
      setBackupError(String(error));
    } finally {
      setBackupBusy(false);
    }
  };

  const importBackup = async () => {
    if (!isTauri()) return;
    setBackupBusy(true);
    setBackupError("");
    setBackupMessage("");
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const { invoke } = await import("@tauri-apps/api/core");
      const source = await open({
        multiple: false,
        filters: [
          { name: "SQLite", extensions: ["db", "sqlite", "sqlite3"] },
          { name: "All files", extensions: ["*"] },
        ],
      });
      if (typeof source !== "string") return;
      await invoke("import_library_backup", { sourcePath: source });
      setBackupMessage(t(language, "settings.backupImportSuccess"));
      window.location.reload();
    } catch (error: unknown) {
      setBackupError(String(error));
    } finally {
      setBackupBusy(false);
    }
  };

  const browseDownloadFolder = async () => {
    if (!isTauri()) return;
    const { open } = await import("@tauri-apps/plugin-dialog");
    const dir = await open({ directory: true, multiple: false });
    if (typeof dir === "string") {
      setForm((current) =>
        current ? withDownloadFolder(current, dir) : current,
      );
    }
  };

  const browseDestination = async (
    field: "movie_destination" | "tv_destination" | "documentary_destination",
  ) => {
    if (!isTauri()) return;
    const { open } = await import("@tauri-apps/plugin-dialog");
    const dir = await open({ directory: true, multiple: false });
    if (typeof dir === "string") {
      setForm((current) => (current ? { ...current, [field]: dir } : current));
    }
  };

  const browseGenreRuleDestination = async (ruleId: string) => {
    if (!isTauri()) return;
    const { open } = await import("@tauri-apps/plugin-dialog");
    const dir = await open({ directory: true, multiple: false });
    if (typeof dir === "string") {
      setForm((current) => {
        if (!current) return current;
        const rules: GenreDestRule[] = JSON.parse(
          current.genre_destinations || "[]",
        );
        const updated = rules.map((r) =>
          r.id === ruleId ? { ...r, destination: dir } : r,
        );
        return { ...current, genre_destinations: JSON.stringify(updated) };
      });
    }
  };

  const addGenreRule = () => {
    setForm((current) => {
      if (!current) return current;
      const rules: GenreDestRule[] = JSON.parse(
        current.genre_destinations || "[]",
      );
      const newRule: GenreDestRule = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        label: "",
        genre_ids: [],
        destination: "",
        media_types: ["all"],
      };
      return {
        ...current,
        genre_destinations: JSON.stringify([...rules, newRule]),
      };
    });
  };

  const removeGenreRule = (ruleId: string) => {
    setForm((current) => {
      if (!current) return current;
      const rules: GenreDestRule[] = JSON.parse(
        current.genre_destinations || "[]",
      );
      return {
        ...current,
        genre_destinations: JSON.stringify(
          rules.filter((r) => r.id !== ruleId),
        ),
      };
    });
  };

  const updateGenreRule = (ruleId: string, patch: Partial<GenreDestRule>) => {
    setForm((current) => {
      if (!current) return current;
      const rules: GenreDestRule[] = JSON.parse(
        current.genre_destinations || "[]",
      );
      const updated = rules.map((r) =>
        r.id === ruleId ? { ...r, ...patch } : r,
      );
      return { ...current, genre_destinations: JSON.stringify(updated) };
    });
  };

  const strayDestinations = destinationsElsewhere(form);

  const ftpStatusText =
    ftpStatus === "ok"
      ? t(language, "common.connected")
      : ftpStatus === "error"
        ? ftpError || t(language, "common.connectionFailed")
        : t(language, "common.testing");

  const folderDirs = rootDirs ?? Object.keys(folderTypes);

  return (
    <div
      className="settings-overlay"
      style={{
        position: "relative",
        height: "100%",
        width: "100%",
        display: "flex",
        flexDirection: "column",
        background: "var(--color-bg)",
        // Bottom tab bar on mobile sits fixed at the viewport bottom and
        // would cover the Settings footer (Save / Save and reindex). Push
        // the whole overlay's content up by the tab bar height + safe-area
        // so the footer is always tappable.
        paddingBottom: isMobile ? "80px" : undefined,
        animation: "detail-page-in 0.22s cubic-bezier(0.16, 1, 0.3, 1)",
      }}
    >
      {/* Sticky back bar — matches DetailPage / TVShowPage pattern. The
          settings page already gets a Settings indicator in the sidebar; this
          bar provides the back action + page identity. */}
      <div
        style={{
          position: "sticky",
          top: 0,
          zIndex: 10,
          display: "flex",
          alignItems: "center",
          gap: isMobile ? 8 : 12,
          // Edge-to-edge on mobile — every pixel of horizontal space helps
          // for the back button + title + version pill to fit comfortably.
          padding: isMobile ? "10px 12px" : "10px 24px",
          // Opaque bg, no backdrop-filter — sticky blur over scrolling
          // content stutters iOS Safari at 120 Hz.
          background: "var(--color-bg)",
          borderBottom:
            "1px solid color-mix(in srgb, var(--color-border) 50%, transparent)",
          flexShrink: 0,
        }}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label={t(language, "settings.close")}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            padding: isMobile ? "10px 14px 10px 12px" : "6px 12px 6px 10px",
            minHeight: isMobile ? 40 : undefined,
            borderRadius: 999,
            border:
              "1px solid color-mix(in srgb, var(--color-border) 70%, transparent)",
            background:
              "color-mix(in srgb, var(--color-surface) 85%, transparent)",
            color: "var(--color-text)",
            fontSize: isMobile ? 14 : 12.5,
            fontWeight: 600,
            cursor: "pointer",
            fontFamily: "inherit",
          }}
        >
          <AppIcon name="arrow-left" size={isMobile ? 16 : 14} strokeWidth={2.2} />
          <span>{language === "es" ? "Atrás" : "Back"}</span>
        </button>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            color: "var(--color-text-muted)",
            fontSize: 12.5,
            minWidth: 0,
            flex: 1,
            overflow: "hidden",
          }}
        >
          <span
            style={{
              color: "var(--color-text)",
              fontWeight: 700,
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
              fontSize: isMobile ? 15 : undefined,
            }}
          >
            {t(language, "settings.title")}
          </span>
        </div>
        {/* Version pill hidden on mobile — every pixel matters for the title
            + back button. The version is still visible in the footer and in
            the Acerca de section. */}
        {!isMobile && (
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              padding: "4px 10px",
              borderRadius: 999,
              background:
                "color-mix(in srgb, var(--color-surface) 70%, transparent)",
              border:
                "1px solid color-mix(in srgb, var(--color-border) 55%, transparent)",
              color: "var(--color-text-muted)",
              fontSize: 11.5,
              fontWeight: 600,
              flexShrink: 0,
            }}
          >
            v{appVersion}
          </span>
        )}
      </div>

      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: "flex",
          flexDirection: isMobile ? "column" : "row",
        }}
      >
      <SettingsNavMenu
        language={language}
        isMobile={isMobile}
        query={settingsQuery}
        onQueryChange={(value) => {
          setSettingsQuery(value);
          panelRef.current?.scrollTo({ top: 0 });
        }}
        activeGroup={activeGroup}
        onGroupChange={setActiveGroup}
        entries={sectionIndex}
        onJump={jumpToSection}
      />

      {/* Scroll area is full width so the bottom footer can span edge-to-edge.
          Content is centred via an inner max-width wrapper. */}
      <div
        ref={panelRef}
        className="settings-panel"
        style={{
          flex: 1,
          minWidth: 0,
          overflowY: "auto",
          overscrollBehavior: "contain",
          background: "transparent",
        }}
      >
        <div
          style={{
            width: "100%",
            maxWidth: 980,
            margin: "0 auto",
            padding: isMobile
              ? "12px 0.875rem 1.5rem"
              : "20px 1.75rem 1.5rem",
          }}
        >
          <div style={{ marginBottom: 14 }}>
            <h2
              style={{
                margin: 0,
                fontSize: isMobile ? 17 : 19,
                fontWeight: 700,
                color: "var(--color-text)",
              }}
            >
              {searchingSettings
                ? t(language, "settingsNav.resultsFor", {
                    query: settingsQuery.trim(),
                  })
                : t(language, activeGroupDef.label)}
            </h2>
            {!searchingSettings && (
              <p style={{ ...subtextStyle, margin: "4px 0 0" }}>
                {t(language, activeGroupDef.description)}
              </p>
            )}
          </div>
          {noSearchResults && (
            <div
              role="status"
              style={{
                padding: "28px 20px",
                borderRadius: "var(--radius-lg)",
                border:
                  "1px dashed color-mix(in srgb, var(--color-border) 90%, transparent)",
                color: "var(--color-text-muted)",
                fontSize: 13.5,
                textAlign: "center",
              }}
            >
              {t(language, "settingsNav.noResults")}
            </div>
          )}
          <SettingsNavContext.Provider
            value={{ activeGroup, query: settingsQuery }}
          >
          <div style={{ display: "grid", gap: 16 }}>
            <SectionCard
              group="general"
              keywords="tema oscuro claro sistema theme dark light"
              icon={Palette}
              title={t(language, "settings.appearanceTitle")}
              description={t(language, "settings.appearanceDescription")}
              defaultOpen={false}
            >
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                {(["system", "dark", "light"] as const).map((option) => {
                  const active = theme === option;
                  const labels: Record<string, string> = {
                    system: t(language, "settings.themeSystem"),
                    dark: t(language, "settings.themeDark"),
                    light: t(language, "settings.themeLight"),
                  };
                  return (
                    <button
                      key={option}
                      onClick={() => setTheme(option)}
                      style={{
                        padding: "9px 18px",
                        borderRadius: "var(--radius-full)",
                        border: active
                          ? "1px solid var(--color-primary)"
                          : "1px solid color-mix(in srgb, var(--color-border) 80%, transparent)",
                        background: active
                          ? "color-mix(in srgb, var(--color-primary) 18%, transparent)"
                          : "color-mix(in srgb, var(--color-surface-2) 84%, transparent)",
                        color: active
                          ? "var(--color-primary)"
                          : "var(--color-text-muted)",
                        cursor: "pointer",
                        fontSize: 13,
                        fontWeight: active ? 700 : 600,
                        transition:
                          "background 0.15s ease, color 0.15s ease, border-color 0.15s ease",
                      }}
                    >
                      {labels[option]}
                    </button>
                  );
                })}
              </div>
              <div
                style={{
                  marginTop: 10,
                  fontSize: 12,
                  color: "var(--color-text-muted)",
                  lineHeight: 1.5,
                }}
              >
                {theme === "system"
                  ? t(language, "settings.themeSystemDesc")
                  : theme === "dark"
                    ? t(language, "settings.themeDarkDesc")
                    : t(language, "settings.themeLightDesc")}
              </div>
              <Mark4kPostersRow language={language} />
            </SectionCard>

            {/* ── Preferences (default tab/sort/view) ───────────────────────── */}
            <PreferencesSection language={language} />

            {/* ── Quality Profiles ──────────────────────────────────────────── */}
            <QualityProfilesSection language={language} />

            <SectionCard
              group="connection"
              keywords="ftp host puerto usuario contraseña tls ftps ruta raiz permisos server port user password"
              icon={Server}
              title={t(language, "settings.ftpTitle")}
              description={t(language, "settings.ftpDescription")}
            >
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: isMobile
                    ? "1fr 80px"
                    : "minmax(0, 1fr) 120px",
                  gap: 12,
                  marginBottom: 12,
                }}
              >
                <div style={fieldStyle}>
                  <label style={labelStyle} htmlFor="settings-field-2">
                    {t(language, "settings.host")}
                  </label>
                  <input
                    id="settings-field-2"
                    style={inputStyle}
                    value={form.ftp_host}
                    onChange={set("ftp_host")}
                  />
                </div>
                <div style={fieldStyle}>
                  <label style={labelStyle} htmlFor="settings-field-3">
                    {t(language, "settings.port")}
                  </label>
                  <input
                    id="settings-field-3"
                    style={inputStyle}
                    type="number"
                    value={form.ftp_port}
                    onChange={set("ftp_port")}
                  />
                </div>
              </div>

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: c2,
                  gap: 12,
                  marginBottom: 12,
                }}
              >
                <div style={fieldStyle}>
                  <label style={labelStyle} htmlFor="settings-field-4">
                    {t(language, "settings.username")}
                  </label>
                  <input
                    id="settings-field-4"
                    style={inputStyle}
                    value={form.ftp_user}
                    onChange={set("ftp_user")}
                  />
                </div>
                <div style={fieldStyle}>
                  <label style={labelStyle} htmlFor="settings-field-5">
                    {t(language, "settings.password")}
                  </label>
                  <input
                    id="settings-field-5"
                    style={inputStyle}
                    type="password"
                    value={form.ftp_pass}
                    onChange={set("ftp_pass")}
                  />
                </div>
              </div>

              <div style={{ ...fieldStyle, marginBottom: 14 }}>
                <label style={labelStyle} htmlFor="settings-field-6">
                  {t(language, "settings.rootPath")}
                </label>
                <input
                  id="settings-field-6"
                  style={inputStyle}
                  value={form.ftp_root}
                  onChange={set("ftp_root")}
                  placeholder="/"
                />
              </div>

              <div style={{ marginBottom: 14 }}>
                <FtpTlsFields
                  language={language}
                  value={{
                    ftp_tls: Boolean(form.ftp_tls),
                    ftp_tls_accept_invalid_certs: Boolean(
                      form.ftp_tls_accept_invalid_certs,
                    ),
                  }}
                  onChange={(next) => {
                    setFtpStatus("idle");
                    setForm((current) =>
                      current ? { ...current, ...next } : current,
                    );
                  }}
                />
              </div>

              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: 10,
                  alignItems: "center",
                  marginBottom: rawList !== null ? 14 : 0,
                }}
              >
                <button
                  onClick={testFtp}
                  disabled={ftpStatus === "testing"}
                  style={ghostBtn}
                >
                  <AppIcon name="activity" size={15} />
                  {ftpStatus === "testing"
                    ? t(language, "common.testing")
                    : t(language, "settings.testConnection")}
                </button>
                {isTauri() && (
                  <button
                    onClick={showRawList}
                    disabled={loadingRaw}
                    style={ghostBtn}
                  >
                    <AppIcon name="folder" size={15} />
                    {loadingRaw
                      ? t(language, "settings.listing")
                      : t(language, "settings.browseRoot")}
                  </button>
                )}
                <StatusPill state={ftpStatus} text={ftpStatusText} />
              </div>

              {canWrite && (
                <FtpPermissionsPanel language={language} buttonStyle={ghostBtn} />
              )}

              {rawList !== null && (
                <div
                  style={{
                    marginTop: 14,
                    borderRadius: "var(--radius)",
                    border:
                      "1px solid color-mix(in srgb, var(--color-border) 74%, transparent)",
                    background:
                      "color-mix(in srgb, var(--color-bg) 70%, transparent)",
                    overflow: "hidden",
                  }}
                >
                  <div
                    style={{
                      padding: "0.75rem 0.9rem",
                      borderBottom:
                        "1px solid color-mix(in srgb, var(--color-border) 60%, transparent)",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 10,
                    }}
                  >
                    <div
                      style={{
                        fontSize: 13,
                        fontWeight: 700,
                        color: "var(--color-text-muted)",
                      }}
                    >
                      {t(language, "settings.rootListing", {
                        count: rawList.length,
                      })}
                    </div>
                    <button
                      onClick={() => setRawList(null)}
                      style={{ ...ghostBtn, padding: "6px 10px", fontSize: 12 }}
                    >
                      {t(language, "settings.dismiss")}
                    </button>
                  </div>
                  <div
                    style={{
                      maxHeight: 220,
                      overflowY: "auto",
                      padding: "0.85rem 0.9rem",
                    }}
                  >
                    {rawList.length === 0 ? (
                      <span style={subtextStyle}>
                        {t(language, "settings.emptyDirectory")}
                      </span>
                    ) : (
                      rawList.map((line, index) => (
                        <div
                          key={index}
                          style={{
                            color: "var(--color-success)",
                            fontSize: 12,
                            fontFamily: "monospace",
                            whiteSpace: "pre-wrap",
                            wordBreak: "break-word",
                            lineHeight: 1.5,
                          }}
                        >
                          {line}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </SectionCard>

            <div style={{ display: "contents" }}>
              <SectionCard
                group="connection"
                keywords="descargas carpeta simultaneas destino downloads folder concurrent"
                icon={Download}
                title={t(language, "settings.downloadsTitle")}
                description={t(language, "settings.downloadsDescription")}
                defaultOpen={false}
              >
                <div style={{ display: "grid", gap: 12 }}>
                  <div style={fieldStyle}>
                    <label style={labelStyle}>
                      {t(language, "settings.downloadFolder")}
                    </label>
                    <div style={{ display: "flex", gap: 8 }}>
                      <input
                        style={{ ...inputStyle, flex: 1 }}
                        value={form.download_folder}
                        onChange={(e) => {
                          const folder = e.target.value;
                          setForm((c) =>
                            c ? withDownloadFolder(c, folder) : c,
                          );
                        }}
                        placeholder={t(
                          language,
                          "settings.downloadFolderPlaceholder",
                        )}
                      />
                      {isTauri() && (
                        <button
                          onClick={browseDownloadFolder}
                          style={{ ...ghostBtn, whiteSpace: "nowrap" }}
                        >
                          <AppIcon name="folder" size={15} />
                          {t(language, "common.browse")}
                        </button>
                      )}
                    </div>
                    <span style={subtextStyle}>
                      {t(language, "settings.downloadFolderHelp")}
                    </span>
                    {strayDestinations.length > 0 && (
                      <div
                        data-testid="stray-destinations"
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 12,
                          padding: "0.75rem 0.9rem",
                          borderRadius: "var(--radius)",
                          border:
                            "1px solid color-mix(in srgb, var(--color-warning) 45%, transparent)",
                          background:
                            "color-mix(in srgb, var(--color-warning) 10%, transparent)",
                        }}
                      >
                        <div style={{ minWidth: 0, flex: "1 1 260px" }}>
                          <div style={{ fontSize: 13, fontWeight: 600 }}>
                            {t(language, "settings.strayDestinations")}
                          </div>
                          {strayDestinations.map((field) => (
                            <div
                              key={field}
                              style={{
                                ...subtextStyle,
                                overflowWrap: "anywhere",
                              }}
                            >
                              {t(language, DEST_LABELS[field])}: {form[field]}
                            </div>
                          ))}
                        </div>
                        <button
                          onClick={() =>
                            setForm((c) =>
                              c
                                ? resetDestinations(c, destinationsElsewhere(c))
                                : c,
                            )
                          }
                          style={ghostBtn}
                        >
                          {t(language, "settings.strayDestinationsFix")}
                        </button>
                      </div>
                    )}
                  </div>

                  <div style={fieldStyle}>
                    <label style={labelStyle} htmlFor="settings-field-7">
                      {t(language, "settings.maxConcurrent")}
                    </label>
                    <input
                      id="settings-field-7"
                      type="number"
                      min={1}
                      max={5}
                      style={{ ...inputStyle, width: 96 }}
                      value={form.max_concurrent_downloads ?? 2}
                      onChange={(event) =>
                        setForm((current) =>
                          current
                            ? {
                                ...current,
                                max_concurrent_downloads: Math.min(
                                  5,
                                  Math.max(1, Number(event.target.value)),
                                ),
                              }
                            : current,
                        )
                      }
                    />
                    <span style={subtextStyle}>
                      {t(language, "settings.maxConcurrentHelp")}
                    </span>
                  </div>
                </div>
              </SectionCard>
              <SectionCard
                group="library"
                keywords="tmdb omdb tvdb imdb idioma puntuaciones notas api key language ratings"
                icon={Languages}
                title={t(language, "settings.metaTitle")}
                description={t(language, "settings.metaDescription")}
                defaultOpen={false}
              >
                <div style={{ display: "grid", gap: 12 }}>
                  <div style={fieldStyle}>
                    <label style={labelStyle}>
                      {t(language, "settings.tmdbKey")}
                    </label>
                    <div style={{ display: "flex", gap: 8 }}>
                      <input
                        style={{ ...inputStyle, flex: 1 }}
                        value={form.tmdb_api_key}
                        onChange={set("tmdb_api_key")}
                        placeholder={t(language, "settings.tmdbPlaceholder")}
                      />
                      <button
                        type="button"
                        onClick={() =>
                          testApiKey(
                            "test_tmdb_key",
                            form.tmdb_api_key,
                            setTmdbTestStatus,
                          )
                        }
                        disabled={tmdbTestStatus === "testing"}
                        style={{
                          padding: "0 14px",
                          borderRadius: 8,
                          border:
                            "1px solid color-mix(in srgb, var(--color-border) 70%, transparent)",
                          background: "var(--color-surface-2)",
                          color: "var(--color-text)",
                          fontWeight: 600,
                          cursor:
                            tmdbTestStatus === "testing"
                              ? "wait"
                              : "pointer",
                        }}
                      >
                        {tmdbTestStatus === "testing"
                          ? t(language, "settings.testing")
                          : tmdbTestStatus === "ok"
                            ? `✓ ${t(language, "settings.tmdbTestOk")}`
                            : tmdbTestStatus === "error"
                              ? `✗ ${t(language, "settings.tmdbTestFail")}`
                              : t(language, "settings.test")}
                      </button>
                    </div>
                    <span style={subtextStyle}>
                      {t(language, "settings.tmdbHelp")}{" "}
                      <ApiKeysGuideLink language={language} />
                    </span>
                  </div>
                  <div style={fieldStyle}>
                    <label style={labelStyle}>
                      {t(language, "settings.omdbKey")}
                    </label>
                    <div style={{ display: "flex", gap: 8 }}>
                      <input
                        style={{ ...inputStyle, flex: 1 }}
                        value={form.omdb_api_key ?? ""}
                        onChange={set("omdb_api_key")}
                        placeholder={t(language, "settings.omdbPlaceholder")}
                      />
                      <button
                        type="button"
                        onClick={() =>
                          testApiKey(
                            "test_omdb_key",
                            form.omdb_api_key ?? "",
                            setOmdbTestStatus,
                          )
                        }
                        disabled={omdbTestStatus === "testing"}
                        style={{
                          padding: "0 14px",
                          borderRadius: 8,
                          border:
                            "1px solid color-mix(in srgb, var(--color-border) 70%, transparent)",
                          background: "var(--color-surface-2)",
                          color: "var(--color-text)",
                          fontWeight: 600,
                          cursor:
                            omdbTestStatus === "testing"
                              ? "wait"
                              : "pointer",
                        }}
                      >
                        {omdbTestStatus === "testing"
                          ? t(language, "settings.testing")
                          : omdbTestStatus === "ok"
                            ? `✓ ${t(language, "settings.omdbTestOk")}`
                            : omdbTestStatus === "error"
                              ? `✗ ${t(language, "settings.omdbTestFail")}`
                              : t(language, "settings.test")}
                      </button>
                    </div>
                    <span style={subtextStyle}>
                      {t(language, "settings.omdbHelp")}{" "}
                      <ApiKeysGuideLink language={language} />
                    </span>
                  </div>
                  <div style={fieldStyle}>
                    <label style={labelStyle}>
                      {t(language, "settings.tvdbKey")}
                    </label>
                    <div style={{ display: "flex", gap: 8 }}>
                      <input
                        style={{ ...inputStyle, flex: 1 }}
                        value={form.tvdb_api_key ?? ""}
                        onChange={set("tvdb_api_key")}
                        placeholder={t(language, "settings.tvdbPlaceholder")}
                      />
                      <button
                        type="button"
                        onClick={() =>
                          testApiKey(
                            "test_tvdb_key",
                            form.tvdb_api_key ?? "",
                            setTvdbTestStatus,
                          )
                        }
                        disabled={tvdbTestStatus === "testing"}
                        style={{
                          padding: "0 14px",
                          borderRadius: 8,
                          border:
                            "1px solid color-mix(in srgb, var(--color-border) 70%, transparent)",
                          background: "var(--color-surface-2)",
                          color: "var(--color-text)",
                          fontWeight: 600,
                          cursor:
                            tvdbTestStatus === "testing"
                              ? "wait"
                              : "pointer",
                        }}
                      >
                        {tvdbTestStatus === "testing"
                          ? t(language, "settings.testing")
                          : tvdbTestStatus === "ok"
                            ? `✓ ${t(language, "settings.tvdbTestOk")}`
                            : tvdbTestStatus === "error"
                              ? `✗ ${t(language, "settings.tvdbTestFail")}`
                              : t(language, "settings.test")}
                      </button>
                    </div>
                    <span style={subtextStyle}>
                      {t(language, "settings.tvdbHelp")}
                    </span>
                  </div>
                  <div style={fieldStyle}>
                    <label style={labelStyle}>
                      {t(language, "settings.ratingOrder")}
                    </label>
                    <div
                      style={{
                        display: "flex",
                        gap: 8,
                        flexWrap: "wrap",
                        alignItems: "center",
                      }}
                    >
                      {parseRatingOrder(form.rating_source_order).map(
                        (source, idx, arr) => (
                          <span
                            key={source}
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 6,
                              padding: "6px 10px",
                              borderRadius: 999,
                              background: "var(--color-surface-2)",
                              border:
                                "1px solid color-mix(in srgb, var(--color-border) 70%, transparent)",
                              fontSize: 12,
                              fontWeight: 700,
                            }}
                          >
                            <span style={{ opacity: 0.5 }}>{idx + 1}.</span>
                            <span>{ratingLabel[source]}</span>
                            <button
                              type="button"
                              onClick={() => moveRatingSource(source, -1)}
                              disabled={idx === 0}
                              aria-label={t(language, "settings.moveUp")}
                              style={{
                                border: "none",
                                background: "transparent",
                                color: "var(--color-text-muted)",
                                cursor: idx === 0 ? "default" : "pointer",
                                fontSize: 14,
                                lineHeight: 1,
                                padding: "0 2px",
                                opacity: idx === 0 ? 0.3 : 1,
                              }}
                            >
                              ◀
                            </button>
                            <button
                              type="button"
                              onClick={() => moveRatingSource(source, 1)}
                              disabled={idx === arr.length - 1}
                              aria-label={t(language, "settings.moveDown")}
                              style={{
                                border: "none",
                                background: "transparent",
                                color: "var(--color-text-muted)",
                                cursor:
                                  idx === arr.length - 1
                                    ? "default"
                                    : "pointer",
                                fontSize: 14,
                                lineHeight: 1,
                                padding: "0 2px",
                                opacity: idx === arr.length - 1 ? 0.3 : 1,
                              }}
                            >
                              ▶
                            </button>
                          </span>
                        ),
                      )}
                      {/* Render any missing canonical source as a disabled chip — they get auto-appended on save */}
                      {CANONICAL_ORDER.filter(
                        (s) =>
                          !parseRatingOrder(form.rating_source_order).includes(s),
                      ).map((s) => (
                        <span
                          key={`missing-${s}`}
                          style={{
                            padding: "6px 10px",
                            borderRadius: 999,
                            border:
                              "1px dashed color-mix(in srgb, var(--color-border) 70%, transparent)",
                            color: "var(--color-text-muted)",
                            fontSize: 12,
                          }}
                        >
                          {ratingLabel[s]}
                        </span>
                      ))}
                    </div>
                    <span style={subtextStyle}>
                      {t(language, "settings.ratingOrderHelp")}
                    </span>
                  </div>
                  <div style={fieldStyle}>
                    <button
                      type="button"
                      onClick={runRatingsRefresh}
                      disabled={
                        ratingsRefreshState === "running" ||
                        (!form.omdb_api_key && !form.tvdb_api_key)
                      }
                      style={{
                        padding: "10px 14px",
                        borderRadius: 8,
                        border:
                          "1px solid color-mix(in srgb, var(--color-border) 70%, transparent)",
                        background: "var(--color-surface-2)",
                        color: "var(--color-text)",
                        fontWeight: 600,
                        cursor:
                          ratingsRefreshState === "running"
                            ? "wait"
                            : "pointer",
                        alignSelf: "flex-start",
                      }}
                    >
                      {ratingsRefreshState === "running"
                        ? t(language, "settings.refreshRatingsRunning")
                        : t(language, "settings.refreshRatings")}
                    </button>
                    {ratingsRefreshMsg && (
                      <span
                        style={{
                          ...subtextStyle,
                          color:
                            ratingsRefreshState === "error"
                              ? "var(--color-danger)"
                              : "var(--color-success)",
                        }}
                      >
                        {ratingsRefreshMsg}
                      </span>
                    )}
                  </div>
                  <div style={fieldStyle}>
                    <label style={labelStyle} htmlFor="settings-field-8">
                      {t(language, "settings.defaultLanguage")}
                    </label>
                    <select
                      id="settings-field-8"
                      style={selectStyle}
                      value={form.default_language ?? "es"}
                      onChange={set("default_language")}
                    >
                      <option value="es">
                        {t(language, "common.languageSpanish")}
                      </option>
                      <option value="en">
                        {t(language, "common.languageEnglish")}
                      </option>
                    </select>
                    <span style={subtextStyle}>
                      {t(language, "settings.defaultLanguageHelp")}
                    </span>
                  </div>
                </div>
              </SectionCard>
            </div>

            {/* ─── Folder Routing ─────────────────────────────────────────── */}
            {canWrite && (
              <SectionCard
                group="library"
                keywords="enrutamiento subidas destino genero carpetas alfabetico routing uploads genre"
                icon={FolderTree}
                title={t(language, "settings.folderRoutingTitle")}
                description={t(language, "settings.folderRoutingDescription")}
                defaultOpen={false}
              >
                {/* ── Three fixed destinations ─────────────────────────────── */}
                <div style={{ display: "grid", gap: 10, marginBottom: 18 }}>
                  {(
                    [
                      {
                        labelKey: "settings.movies" as const,
                        field: "movie_destination" as const,
                        placeholder: "e.g. /mnt/media/Movies",
                      },
                      {
                        labelKey: "settings.tvShows" as const,
                        field: "tv_destination" as const,
                        placeholder: "e.g. /mnt/media/TV Shows",
                      },
                      {
                        labelKey: "settings.documentaries" as const,
                        field: "documentary_destination" as const,
                        placeholder: "e.g. /mnt/media/Documentaries",
                      },
                    ] as const
                  ).map(({ labelKey, field, placeholder }) => (
                    <div key={field} style={fieldStyle}>
                      <label style={labelStyle}>{t(language, labelKey)}</label>
                      <div style={{ display: "flex", gap: 8 }}>
                        <input
                          style={{ ...inputStyle, flex: 1 }}
                          value={form[field]}
                          onChange={(e) =>
                            setForm((c) =>
                              c ? { ...c, [field]: e.target.value } : c,
                            )
                          }
                          placeholder={placeholder}
                        />
                        {isTauri() && (
                          <button
                            onClick={() => browseDestination(field)}
                            style={{ ...ghostBtn, whiteSpace: "nowrap" }}
                          >
                            <AppIcon name="folder" size={15} />
                            {t(language, "common.browse")}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                {/* ── Alphabetical subfolders toggle ───────────────────────── */}
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 16,
                    padding: "0.75rem 0.9rem",
                    borderRadius: "var(--radius)",
                    border:
                      "1px solid color-mix(in srgb, var(--color-border) 72%, transparent)",
                    background:
                      "color-mix(in srgb, var(--color-surface-2) 70%, transparent)",
                    marginBottom: 20,
                  }}
                >
                  <div>
                    <div
                      style={{
                        fontSize: 14,
                        fontWeight: 600,
                        color: "var(--color-text)",
                        marginBottom: 2,
                      }}
                    >
                      {t(language, "settings.alphabeticalSubfolders")}
                    </div>
                    <div style={subtextStyle}>
                      {t(language, "settings.alphabeticalSubfoldersHelp")}
                    </div>
                  </div>
                  <button
                    role="switch"
                    aria-checked={form.alphabetical_subfolders}
                    aria-label={t(language, "settings.alphabeticalSubfolders")}
                    onClick={() =>
                      setForm((c) =>
                        c
                          ? {
                              ...c,
                              alphabetical_subfolders:
                                !c.alphabetical_subfolders,
                            }
                          : c,
                      )
                    }
                    style={{
                      flexShrink: 0,
                      width: 44,
                      height: 24,
                      borderRadius: 999,
                      border: "none",
                      cursor: "pointer",
                      background: form.alphabetical_subfolders
                        ? "var(--color-primary)"
                        : "var(--color-border)",
                      position: "relative",
                      transition: "background 0.15s ease",
                    }}
                  >
                    <span
                      style={{
                        position: "absolute",
                        top: 3,
                        left: form.alphabetical_subfolders ? 23 : 3,
                        width: 18,
                        height: 18,
                        borderRadius: 999,
                        background: "#fff",
                        transition: "left 0.15s ease",
                      }}
                    />
                  </button>
                </div>

                {/* ── Genre rules ──────────────────────────────────────────── */}
                <div style={{ marginBottom: 10 }}>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      marginBottom: 10,
                    }}
                  >
                    <div>
                      <div
                        style={{
                          fontSize: 14,
                          fontWeight: 700,
                          color: "var(--color-text)",
                        }}
                      >
                        {t(language, "settings.genreRules")}
                      </div>
                      <div style={subtextStyle}>
                        {t(language, "settings.genreRulesHelp")}
                      </div>
                    </div>
                    <button
                      onClick={addGenreRule}
                      style={{ ...primaryBtn, whiteSpace: "nowrap" }}
                    >
                      <AppIcon name="activity" size={15} />
                      {t(language, "settings.addRule")}
                    </button>
                  </div>

                  {(() => {
                    const rules: GenreDestRule[] = (() => {
                      try {
                        return JSON.parse(form.genre_destinations || "[]");
                      } catch {
                        return [];
                      }
                    })();
                    if (rules.length === 0) {
                      return (
                        <div
                          style={{
                            borderRadius: "var(--radius)",
                            border:
                              "1px dashed color-mix(in srgb, var(--color-border) 76%, transparent)",
                            padding: "1rem",
                            color: "var(--color-text-muted)",
                            fontSize: 13,
                          }}
                        >
                          {t(language, "settings.noGenreRules")}
                        </div>
                      );
                    }
                    return (
                      <div style={{ display: "grid", gap: 10 }}>
                        {rules.map((rule) => (
                          <div
                            key={rule.id}
                            style={{
                              borderRadius: "var(--radius)",
                              border:
                                "1px solid color-mix(in srgb, var(--color-border) 72%, transparent)",
                              background:
                                "color-mix(in srgb, var(--color-surface-2) 70%, transparent)",
                              padding: "0.9rem",
                            }}
                          >
                            <div
                              style={{
                                display: "grid",
                                gridTemplateColumns: c2,
                                gap: 10,
                                marginBottom: 10,
                              }}
                            >
                              <div style={fieldStyle}>
                                <label style={labelStyle} htmlFor="settings-field-9">
                                  {t(language, "settings.ruleName")}
                                </label>
                                <input
                                  id="settings-field-9"
                                  style={inputStyle}
                                  value={rule.label}
                                  placeholder="e.g. Animation"
                                  onChange={(e) =>
                                    updateGenreRule(rule.id, {
                                      label: e.target.value,
                                    })
                                  }
                                />
                              </div>
                              <div style={fieldStyle}>
                                <label style={labelStyle} htmlFor="settings-field-10">
                                  {t(language, "settings.applyTo")}
                                </label>
                                <select
                                  id="settings-field-10"
                                  style={selectStyle}
                                  value={rule.media_types[0] ?? "all"}
                                  onChange={(e) =>
                                    updateGenreRule(rule.id, {
                                      media_types: [
                                        e.target
                                          .value as GenreDestRule["media_types"][0],
                                      ],
                                    })
                                  }
                                >
                                  <option value="all">
                                    {t(language, "settings.allTypes")}
                                  </option>
                                  <option value="movie">
                                    {t(language, "settings.movies")}
                                  </option>
                                  <option value="tv">
                                    {t(language, "settings.tvShows")}
                                  </option>
                                  <option value="documentary">
                                    {t(language, "settings.documentaries")}
                                  </option>
                                </select>
                              </div>
                            </div>

                            <div style={{ ...fieldStyle, marginBottom: 10 }}>
                              <label style={labelStyle}>
                                {t(language, "settings.genres")}
                              </label>
                              <div
                                style={{
                                  display: "flex",
                                  flexWrap: "wrap",
                                  gap: 6,
                                  padding: "0.6rem",
                                  borderRadius: "var(--radius)",
                                  border:
                                    "1px solid color-mix(in srgb, var(--color-border) 78%, transparent)",
                                  background:
                                    "color-mix(in srgb, var(--color-surface-2) 84%, transparent)",
                                  minHeight: 44,
                                }}
                              >
                                {[...GENRE_LIST]
                                  .sort((a, b) =>
                                    t(
                                      language,
                                      a.i18nKey as never,
                                    ).localeCompare(
                                      t(language, b.i18nKey as never),
                                    ),
                                  )
                                  .map((g) => {
                                    const active = rule.genre_ids.includes(
                                      g.id,
                                    );
                                    return (
                                      <button
                                        key={g.id}
                                        onClick={() => {
                                          const next = active
                                            ? rule.genre_ids.filter(
                                                (id) => id !== g.id,
                                              )
                                            : [...rule.genre_ids, g.id];
                                          updateGenreRule(rule.id, {
                                            genre_ids: next,
                                          });
                                        }}
                                        style={{
                                          padding: "4px 10px",
                                          borderRadius: "var(--radius-full)",
                                          border: active
                                            ? "1px solid var(--color-primary)"
                                            : "1px solid color-mix(in srgb, var(--color-border) 80%, transparent)",
                                          background: active
                                            ? "color-mix(in srgb, var(--color-primary) 18%, transparent)"
                                            : "transparent",
                                          color: active
                                            ? "var(--color-primary)"
                                            : "var(--color-text-muted)",
                                          cursor: "pointer",
                                          fontSize: 12,
                                          fontWeight: active ? 700 : 500,
                                          transition:
                                            "background 0.15s ease, color 0.15s ease, border-color 0.15s ease",
                                        }}
                                      >
                                        {t(language, g.i18nKey as never)}
                                      </button>
                                    );
                                  })}
                              </div>
                            </div>

                            <div
                              style={{
                                display: "flex",
                                gap: 8,
                                alignItems: "flex-end",
                              }}
                            >
                              <div style={{ ...fieldStyle, flex: 1 }}>
                                <label style={labelStyle} htmlFor="settings-field-11">
                                  {t(language, "settings.destination")}
                                </label>
                                <input
                                  id="settings-field-11"
                                  style={inputStyle}
                                  value={rule.destination}
                                  placeholder="e.g. /mnt/media/Animation"
                                  onChange={(e) =>
                                    updateGenreRule(rule.id, {
                                      destination: e.target.value,
                                    })
                                  }
                                />
                              </div>
                              {isTauri() && (
                                <button
                                  onClick={() =>
                                    browseGenreRuleDestination(rule.id)
                                  }
                                  style={{ ...ghostBtn, whiteSpace: "nowrap" }}
                                >
                                  <AppIcon name="folder" size={15} />
                                  {t(language, "common.browse")}
                                </button>
                              )}
                              <button
                                onClick={() => removeGenreRule(rule.id)}
                                style={{
                                  ...ghostBtn,
                                  border:
                                    "1px solid color-mix(in srgb, var(--color-danger) 60%, transparent)",
                                  color: "var(--color-danger)",
                                  whiteSpace: "nowrap",
                                }}
                              >
                                <AppIcon name="close" size={14} />
                                {t(language, "common.remove")}
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    );
                  })()}
                </div>
              </SectionCard>
            )}
            {/* ─── end Folder Routing ───────────────────────────────────── */}

            <SectionCard
              group="library"
              keywords="tipos carpeta peliculas series documentales folder types"
              icon={FolderCog}
              title={t(language, "settings.folderTypesTitle")}
              description={t(language, "settings.folderTypesDescription")}
              defaultOpen={false}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  gap: 12,
                  alignItems: "center",
                  marginBottom: 14,
                  flexWrap: "wrap",
                }}
              >
                <div style={subtextStyle}>
                  {t(language, "settings.folderTypesHelp")}
                </div>
                <button
                  onClick={loadRootDirs}
                  disabled={loadingDirs}
                  style={ghostBtn}
                >
                  <AppIcon name="refresh" size={15} />
                  {loadingDirs
                    ? t(language, "settings.loading")
                    : t(language, "settings.loadRootFolders")}
                </button>
              </div>

              {rootDirsError && (
                <div
                  role="alert"
                  style={{
                    ...subtextStyle,
                    color: "var(--color-danger)",
                    marginBottom: 10,
                  }}
                >
                  {rootDirsError}
                </div>
              )}

              {folderDirs.length > 0 ? (
                <div style={{ display: "grid", gap: 8 }}>
                  {folderDirs.map((dir) => (
                    <div
                      key={dir}
                      style={{
                        display: "grid",
                        gridTemplateColumns: isMobile
                          ? "1fr"
                          : "minmax(0, 1fr) 220px",
                        gap: isMobile ? 8 : 12,
                        alignItems: "center",
                        padding: "0.8rem 0.9rem",
                        borderRadius: "var(--radius)",
                        border:
                          "1px solid color-mix(in srgb, var(--color-border) 70%, transparent)",
                        background:
                          "color-mix(in srgb, var(--color-surface-2) 70%, transparent)",
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            marginBottom: 4,
                          }}
                        >
                          <AppIcon name="folder" size={15} />
                          <span
                            style={{
                              fontSize: 14,
                              fontWeight: 700,
                              color: "var(--color-text)",
                              whiteSpace: "nowrap",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                            }}
                          >
                            {dir}
                          </span>
                        </div>
                        <div style={{ ...subtextStyle, fontSize: 11 }}>
                          {t(language, "settings.folderRowHelp")}
                        </div>
                      </div>
                      <select
                        value={folderTypes[dir] ?? ""}
                        onChange={(event) =>
                          setFolderType(dir, event.target.value)
                        }
                        style={selectStyle}
                      >
                        <option value="">
                          {t(language, "settings.ignore")}
                        </option>
                        <option value="movie">
                          {t(language, "settings.movies")}
                        </option>
                        <option value="tv">
                          {t(language, "settings.tvShows")}
                        </option>
                        <option value="documentary">
                          {t(language, "settings.documentaries")}
                        </option>
                        <option value="mixed">
                          {t(language, "settings.mixed")}
                        </option>
                      </select>
                    </div>
                  ))}
                </div>
              ) : (
                <div
                  style={{
                    borderRadius: "var(--radius)",
                    border:
                      "1px dashed color-mix(in srgb, var(--color-border) 76%, transparent)",
                    padding: "1rem",
                    color: "var(--color-text-muted)",
                    fontSize: 13,
                  }}
                >
                  {t(language, "settings.noRootFolders")}
                </div>
              )}
            </SectionCard>

            <SectionCard
              group="connection"
              keywords="emby plex jellyfin servidor multimedia media server token"
              icon={MonitorPlay}
              title={t(language, "settings.mediaServersTitle")}
              description={t(language, "settings.mediaServersDescription")}
              defaultOpen={false}
            >
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: c2,
                  gap: 12,
                }}
              >
                <div
                  style={{
                    borderRadius: "var(--radius)",
                    border:
                      "1px solid color-mix(in srgb, var(--color-border) 72%, transparent)",
                    background:
                      "color-mix(in srgb, var(--color-surface-2) 78%, transparent)",
                    padding: "0.9rem",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 12,
                      marginBottom: 12,
                    }}
                  >
                    <div>
                      <div
                        style={{
                          fontSize: 14,
                          fontWeight: 700,
                          color: "var(--color-text)",
                        }}
                      >
                        Emby
                      </div>
                      <div style={subtextStyle}>
                        {t(language, "settings.embyDescription")}
                      </div>
                    </div>
                    <StatusPill
                      state={embyStatus}
                      text={
                        embyStatus === "ok"
                          ? `${t(language, "common.connected")} — ${embyMsg}`
                          : embyStatus === "error"
                            ? embyMsg
                            : t(language, "common.testing")
                      }
                    />
                  </div>

                  <div style={{ display: "grid", gap: 12 }}>
                    <div style={fieldStyle}>
                      <label style={labelStyle} htmlFor="settings-field-12">
                        {t(language, "settings.serverUrl")}
                      </label>
                      <input
                        id="settings-field-12"
                        style={inputStyle}
                        value={form.emby_url}
                        onChange={set("emby_url")}
                        placeholder="http://192.168.1.x:8096"
                      />
                    </div>
                    <div style={fieldStyle}>
                      <label style={labelStyle} htmlFor="settings-field-13">
                        {t(language, "settings.apiKey")}
                      </label>
                      <input
                        id="settings-field-13"
                        style={inputStyle}
                        value={form.emby_api_key}
                        onChange={set("emby_api_key")}
                        placeholder={t(language, "settings.embyApiPlaceholder")}
                        type="password"
                      />
                    </div>
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 10,
                        flexWrap: "wrap",
                      }}
                    >
                      <span style={subtextStyle}>
                        {t(language, "settings.embyHelp")}
                      </span>
                      <button
                        onClick={testEmby}
                        disabled={
                          embyStatus === "testing" ||
                          !form.emby_url ||
                          !form.emby_api_key
                        }
                        style={ghostBtn}
                      >
                        <AppIcon name="activity" size={15} />
                        {embyStatus === "testing"
                          ? t(language, "common.testing")
                          : t(language, "settings.testConnection")}
                      </button>
                    </div>
                  </div>
                </div>

                <div
                  style={{
                    borderRadius: "var(--radius)",
                    border:
                      "1px solid color-mix(in srgb, var(--color-border) 72%, transparent)",
                    background:
                      "color-mix(in srgb, var(--color-surface-2) 78%, transparent)",
                    padding: "0.9rem",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 12,
                      marginBottom: 12,
                    }}
                  >
                    <div>
                      <div
                        style={{
                          fontSize: 14,
                          fontWeight: 700,
                          color: "var(--color-text)",
                        }}
                      >
                        Plex
                      </div>
                      <div style={subtextStyle}>
                        {t(language, "settings.plexDescription")}
                      </div>
                    </div>
                    <StatusPill
                      state={plexStatus}
                      text={
                        plexStatus === "ok"
                          ? `${t(language, "common.connected")} — ${plexMsg}`
                          : plexStatus === "error"
                            ? plexMsg
                            : t(language, "common.testing")
                      }
                    />
                  </div>

                  <div style={{ display: "grid", gap: 12 }}>
                    <div style={fieldStyle}>
                      <label style={labelStyle} htmlFor="settings-field-14">
                        {t(language, "settings.serverUrl")}
                      </label>
                      <input
                        id="settings-field-14"
                        style={inputStyle}
                        value={form.plex_url}
                        onChange={set("plex_url")}
                        placeholder="http://192.168.1.x:32400"
                      />
                    </div>
                    <div style={fieldStyle}>
                      <label style={labelStyle} htmlFor="settings-field-15">
                        {t(language, "settings.plexToken")}
                      </label>
                      <input
                        id="settings-field-15"
                        style={inputStyle}
                        value={form.plex_token}
                        onChange={set("plex_token")}
                        placeholder={t(
                          language,
                          "settings.plexTokenPlaceholder",
                        )}
                        type="password"
                      />
                    </div>
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 10,
                        flexWrap: "wrap",
                      }}
                    >
                      <span style={subtextStyle}>
                        {t(language, "settings.plexHelp")}
                      </span>
                      <button
                        onClick={testPlex}
                        disabled={
                          plexStatus === "testing" ||
                          !form.plex_url ||
                          !form.plex_token
                        }
                        style={ghostBtn}
                      >
                        <AppIcon name="activity" size={15} />
                        {plexStatus === "testing"
                          ? t(language, "common.testing")
                          : t(language, "settings.testConnection")}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </SectionCard>
            <SectionCard
              group="connection"
              anchor="peticiones"
              keywords="cuenta boxteam account peticiones requests pedir votar servidor bot telegram ftp"
              icon={Inbox}
              title={language === "es" ? "Cuenta BoxTeam" : "BoxTeam account"}
              description={
                language === "es"
                  ? "Tu cuenta en el grupo: con ella pides títulos y votas desde BoxTeam."
                  : "Your account in the group: ask for titles and vote from BoxTeam."
              }
              defaultOpen={focusSection === "peticiones"}
            >
              <PeticionesSettings
                language={language}
                url={form.peticiones_url ?? ""}
                onUrlChange={(value) =>
                  setForm((f) => (f ? { ...f, peticiones_url: value } : f))
                }
                savedUrl={savedForm?.peticiones_url ?? ""}
                canWrite={canWrite}
                canTest={canConfigureChannel}
              />
            </SectionCard>
            {onUploadQueueModeChange && (
              <SectionCard
                group="general"
                anchor="uploads"
                keywords="subidas cola orden pausa uploads queue order pause temporada episodios"
                icon={ListOrdered}
                title={language === "es" ? "Subidas" : "Uploads"}
                description={
                  language === "es"
                    ? "Cómo se suben los archivos que añades en Subidas."
                    : "How the files you add in Uploads go up."
                }
                defaultOpen={false}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 16,
                  }}
                >
                  <div>
                    <div
                      style={{
                        fontSize: 14,
                        fontWeight: 600,
                        color: "var(--color-text)",
                        marginBottom: 2,
                      }}
                    >
                      {language === "es" ? "Modo cola" : "Queue mode"}
                    </div>
                    <div style={subtextStyle}>
                      {language === "es"
                        ? "Lo que añadas espera en una cola hasta que pulses «Iniciar cola», y luego sube de una en una en el orden que elijas. Los episodios de una serie se ordenan solos por temporada y capítulo y se mueven juntos. Apagado, las subidas empiezan en cuanto las añades, como siempre. Se aplica al momento."
                        : "What you add waits in a queue until you press “Start queue”, then goes up one at a time in the order you choose. A show's episodes sort themselves by season and episode and move together. Off, uploads start as soon as you add them, as always. Applies right away."}
                    </div>
                  </div>
                  <Toggle
                    label={language === "es" ? "Modo cola" : "Queue mode"}
                    checked={!!uploadQueueMode}
                    onChange={onUploadQueueModeChange}
                  />
                </div>
              </SectionCard>
            )}
            {isTauri() && (
              <SectionCard
                group="general"
                keywords="escritorio bandeja cerrar ventana tray close window"
                icon={AppWindow}
                title={t(language, "settings.desktopTitle")}
                description={t(language, "settings.desktopDescription")}
                defaultOpen={false}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 16,
                  }}
                >
                  <div>
                    <div
                      style={{
                        fontSize: 14,
                        fontWeight: 600,
                        color: "var(--color-text)",
                        marginBottom: 2,
                      }}
                    >
                      {t(language, "settings.closeToTrayLabel")}
                    </div>
                    <div style={subtextStyle}>
                      {t(language, "settings.closeToTrayHelp")}
                    </div>
                  </div>
                  <button
                    role="switch"
                    aria-checked={form?.close_to_tray ?? true}
                    aria-label={t(language, "settings.closeToTrayLabel")}
                    onClick={() =>
                      setForm((c) =>
                        c ? { ...c, close_to_tray: !c.close_to_tray } : c,
                      )
                    }
                    style={{
                      flexShrink: 0,
                      width: 44,
                      height: 24,
                      borderRadius: 999,
                      border: "none",
                      cursor: "pointer",
                      background:
                        (form?.close_to_tray ?? true)
                          ? "var(--color-primary)"
                          : "var(--color-border)",
                      position: "relative",
                      transition: "background 0.15s ease",
                    }}
                  >
                    <span
                      style={{
                        position: "absolute",
                        top: 3,
                        left: (form?.close_to_tray ?? true) ? 23 : 3,
                        width: 18,
                        height: 18,
                        borderRadius: 999,
                        background: "#fff",
                        transition: "left 0.15s ease",
                      }}
                    />
                  </button>
                </div>
              </SectionCard>
            )}

            {webGuiConfig && (
              <SectionCard
                group="connection"
                keywords="web lan navegador acceso remoto puerto usuarios browser remote port"
                icon={Globe}
                title={t(language, "settings.webInterfaceTitle")}
                description={t(language, "settings.webInterfaceDescription")}
                defaultOpen={false}
              >
                <div
                  style={{ display: "flex", flexDirection: "column", gap: 14 }}
                >
                  {/* Enable toggle — only shown in Tauri desktop mode; in headless/web the server is always on */}
                  {isTauri() && (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                      }}
                    >
                      <span
                        style={{
                          fontSize: 14,
                          fontWeight: 600,
                          color: "var(--color-text)",
                        }}
                      >
                        {t(language, "settings.webInterfaceEnable")}
                      </span>
                      <Toggle label={t(language, "settings.webInterfaceEnable")}
                        checked={webGuiConfig.enabled}
                        onChange={(v) =>
                          setWebGuiConfig((c) => (c ? { ...c, enabled: v } : c))
                        }
                      />
                    </div>
                  )}

                  {(isTauri() ? webGuiConfig.enabled : true) && (
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: 12,
                      }}
                    >
                      {/* info banner in headless mode */}
                      {!isTauri() && (
                        <div
                          style={{
                            fontSize: 12,
                            color: "var(--color-text-muted)",
                            background:
                              "color-mix(in srgb, var(--color-surface-2) 80%, transparent)",
                            border:
                              "1px solid color-mix(in srgb, var(--color-border) 60%, transparent)",
                            borderRadius: "var(--radius)",
                            padding: "8px 12px",
                          }}
                        >
                          El host y puerto se configuran mediante variables de entorno en modo servidor. Edita solo la URL pública y el puerto expuesto si usas un proxy inverso.
                        </div>
                      )}

                      {/* host + port on same row, aligned */}
                      <div
                        style={{
                          display: "grid",
                          gridTemplateColumns: isMobile ? "1fr 100px" : "1fr 120px",
                          gap: 10,
                        }}
                      >
                        <div style={fieldStyle}>
                          <label style={labelStyle} htmlFor="settings-field-16">
                            {t(language, "settings.webInterfaceBindHost")}
                          </label>
                          <input
                            id="settings-field-16"
                            style={{
                              ...inputStyle,
                              ...(!isTauri() && {
                                opacity: 0.45,
                                cursor: "not-allowed",
                              }),
                            }}
                            disabled={!isTauri()}
                            value={webGuiConfig.host}
                            onChange={(e) =>
                              setWebGuiConfig((c) =>
                                c ? { ...c, host: e.target.value } : c,
                              )
                            }
                            placeholder="0.0.0.0"
                          />
                        </div>
                        <div style={fieldStyle}>
                          <label style={labelStyle} htmlFor="settings-field-17">
                            {t(language, "settings.port")}
                          </label>
                          <input
                            id="settings-field-17"
                            style={{
                              ...inputStyle,
                              ...(!isTauri() && {
                                opacity: 0.45,
                                cursor: "not-allowed",
                              }),
                            }}
                            disabled={!isTauri()}
                            type="number"
                            min={1024}
                            max={65535}
                            value={webGuiConfig.port}
                            onChange={(e) =>
                              setWebGuiConfig((c) =>
                                c
                                  ? {
                                      ...c,
                                      port: parseInt(e.target.value) || c.port,
                                    }
                                  : c,
                              )
                            }
                          />
                        </div>
                      </div>

                      {/* exposed port + app url aligned to same grid */}
                      <div
                        style={{
                          display: "grid",
                          gridTemplateColumns: isMobile ? "1fr" : "1fr 120px",
                          gap: 10,
                        }}
                      >
                        <div style={fieldStyle}>
                          <label style={labelStyle} htmlFor="settings-field-18">
                            {t(language, "settings.webInterfaceAppUrl")}
                          </label>
                          <input
                            id="settings-field-18"
                            style={inputStyle}
                            value={webGuiConfig.app_url}
                            placeholder="http://192.168.1.x:47860"
                            onChange={(e) =>
                              setWebGuiConfig((c) =>
                                c ? { ...c, app_url: e.target.value } : c,
                              )
                            }
                          />
                        </div>
                        <div style={fieldStyle}>
                          <label style={labelStyle} htmlFor="settings-field-19">
                            {t(language, "settings.webInterfaceExposedPort")}
                          </label>
                          <input
                            id="settings-field-19"
                            style={inputStyle}
                            type="number"
                            min={0}
                            max={65535}
                            value={webGuiConfig.exposed_port ?? ""}
                            placeholder={t(
                              language,
                              "settings.webInterfaceSameAsPort",
                            )}
                            onChange={(e) =>
                              setWebGuiConfig((c) =>
                                c
                                  ? {
                                      ...c,
                                      exposed_port: e.target.value
                                        ? parseInt(e.target.value)
                                        : null,
                                    }
                                  : c,
                              )
                            }
                          />
                        </div>
                      </div>

                      {/* OTP / SMTP */}
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 10,
                        }}
                      >
                        <span
                          style={{
                            fontSize: 13,
                            fontWeight: 600,
                            color: "var(--color-text)",
                          }}
                        >
                          {t(language, "settings.webInterfaceOtp")}
                        </span>
                        <Toggle label={t(language, "settings.webInterfaceOtp")}
                          checked={webGuiConfig.otp_enabled}
                          onChange={(v) =>
                            setWebGuiConfig((c) =>
                              c ? { ...c, otp_enabled: v } : c,
                            )
                          }
                        />
                      </div>

                      {webGuiConfig.otp_enabled && (
                        <div
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            gap: 10,
                            padding: "10px 12px",
                            borderRadius: "var(--radius)",
                            border: "1px solid var(--color-border)",
                            background: "var(--color-surface-2)",
                          }}
                        >
                          <div
                            style={{
                              fontSize: 12,
                              fontWeight: 700,
                              letterSpacing: "0.04em",
                              textTransform: "uppercase" as const,
                              color: "var(--color-text-muted)",
                            }}
                          >
                            {t(language, "settings.webInterfaceSmtpSettings")}
                          </div>
                          <div
                            style={{
                              display: "grid",
                              gridTemplateColumns: isMobile
                                ? "1fr"
                                : "1fr 100px 120px",
                              gap: 10,
                            }}
                          >
                            <div style={fieldStyle}>
                              <label style={labelStyle} htmlFor="settings-field-20">
                                {t(language, "settings.webInterfaceSmtpHost")}
                              </label>
                              <input
                                id="settings-field-20"
                                style={inputStyle}
                                value={webGuiConfig.smtp_host}
                                placeholder="smtp.gmail.com"
                                onChange={(e) =>
                                  setWebGuiConfig((c) =>
                                    c ? { ...c, smtp_host: e.target.value } : c,
                                  )
                                }
                              />
                            </div>
                            <div style={fieldStyle}>
                              <label style={labelStyle} htmlFor="settings-field-21">
                                {t(language, "settings.port")}
                              </label>
                              <input
                                id="settings-field-21"
                                style={inputStyle}
                                type="number"
                                value={webGuiConfig.smtp_port}
                                onChange={(e) =>
                                  setWebGuiConfig((c) =>
                                    c
                                      ? {
                                          ...c,
                                          smtp_port:
                                            parseInt(e.target.value) ||
                                            c.smtp_port,
                                        }
                                      : c,
                                  )
                                }
                              />
                            </div>
                            <div style={fieldStyle}>
                              <label style={labelStyle} htmlFor="settings-field-22">TLS</label>
                              <select
                                id="settings-field-22"
                                style={selectStyle}
                                value={webGuiConfig.smtp_tls_mode}
                                onChange={(e) =>
                                  setWebGuiConfig((c) =>
                                    c ? { ...c, smtp_tls_mode: e.target.value } : c,
                                  )
                                }
                              >
                                <option value="starttls">STARTTLS (587)</option>
                                <option value="tls">TLS (465)</option>
                              </select>
                            </div>
                          </div>
                          <div
                            style={{
                              display: "grid",
                              gridTemplateColumns: c2,
                              gap: 10,
                            }}
                          >
                            <div style={fieldStyle}>
                              <label style={labelStyle} htmlFor="settings-field-23">
                                {t(language, "settings.username")}
                              </label>
                              <input
                                id="settings-field-23"
                                style={inputStyle}
                                value={webGuiConfig.smtp_user}
                                onChange={(e) =>
                                  setWebGuiConfig((c) =>
                                    c ? { ...c, smtp_user: e.target.value } : c,
                                  )
                                }
                              />
                            </div>
                            <div style={fieldStyle}>
                              <label style={labelStyle} htmlFor="settings-field-24">
                                {t(language, "settings.password")}
                              </label>
                              <input
                                id="settings-field-24"
                                style={inputStyle}
                                type="password"
                                value={webGuiConfig.smtp_pass}
                                onChange={(e) =>
                                  setWebGuiConfig((c) =>
                                    c ? { ...c, smtp_pass: e.target.value } : c,
                                  )
                                }
                              />
                            </div>
                          </div>
                          <div style={fieldStyle}>
                            <label style={labelStyle} htmlFor="settings-field-25">
                              {t(language, "settings.webInterfaceFromAddress")}
                            </label>
                            <input
                              id="settings-field-25"
                              style={inputStyle}
                              type="email"
                              value={webGuiConfig.smtp_from}
                              placeholder="boxteam@tudominio.com"
                              onChange={(e) =>
                                setWebGuiConfig((c) =>
                                  c ? { ...c, smtp_from: e.target.value } : c,
                                )
                              }
                            />
                          </div>
                          {/* SMTP test button */}
                          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                            <button
                              style={{
                                padding: "8px 16px",
                                borderRadius: "var(--radius-full)",
                                border: "1px solid var(--color-border)",
                                background: "var(--color-surface-2)",
                                color: "var(--color-text)",
                                fontSize: 13,
                                fontWeight: 600,
                                cursor: smtpTesting ? "default" : "pointer",
                                opacity: smtpTesting ? 0.6 : 1,
                              }}
                              disabled={smtpTesting || !webGuiConfig.smtp_host}
                              onClick={async () => {
                                setSmtpTesting(true);
                                setSmtpTestResult(null);
                                try {
                                  await call("save_webgui_config", { config: webGuiConfig });
                                  const r = await call<{ ok: boolean; sent_to: string }>("test_smtp");
                                  setSmtpTestResult({ ok: true, msg: `Email enviado a ${r.sent_to}` });
                                } catch (e: unknown) {
                                  setSmtpTestResult({ ok: false, msg: e instanceof Error ? e.message : String(e) });
                                } finally {
                                  setSmtpTesting(false);
                                }
                              }}
                            >
                              {smtpTesting ? "Enviando..." : "Probar SMTP"}
                            </button>
                            {smtpTestResult && (
                              <span style={{ fontSize: 12, color: smtpTestResult.ok ? "var(--color-success)" : "var(--color-danger)", fontWeight: 600 }}>
                                {smtpTestResult.msg}
                              </span>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* ── PWA settings ─────────────────────────────────────── */}
                  <div
                    style={{
                      borderTop:
                        "1px solid color-mix(in srgb, var(--color-border) 60%, transparent)",
                      paddingTop: 14,
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        marginBottom: 12,
                      }}
                    >
                      <div>
                        <div
                          style={{
                            fontSize: 14,
                            fontWeight: 700,
                            color: "var(--color-text)",
                            marginBottom: 2,
                          }}
                        >
                          {t(language, "settings.pwaTitle")}
                        </div>
                        <div style={subtextStyle}>
                          {t(language, "settings.pwaDescription")}
                        </div>
                      </div>
                      <Toggle label={t(language, "settings.pwaTitle")}
                        checked={webGuiConfig.pwa_enabled}
                        onChange={(v) =>
                          setWebGuiConfig((c) =>
                            c ? { ...c, pwa_enabled: v } : c,
                          )
                        }
                      />
                    </div>
                    {webGuiConfig.pwa_enabled && (
                      <div
                        style={{
                          display: "grid",
                          gridTemplateColumns: c2,
                          gap: 12,
                        }}
                      >
                        <div style={fieldStyle}>
                          <label style={labelStyle} htmlFor="settings-field-26">
                            {t(language, "settings.pwaName")}
                          </label>
                          <input
                            id="settings-field-26"
                            style={inputStyle}
                            value={webGuiConfig.pwa_name}
                            onChange={(e) =>
                              setWebGuiConfig((c) =>
                                c ? { ...c, pwa_name: e.target.value } : c,
                              )
                            }
                            placeholder="BoxTeam"
                          />
                        </div>
                        <div style={fieldStyle}>
                          <label style={labelStyle} htmlFor="settings-field-27">
                            {t(language, "settings.pwaShortName")}
                          </label>
                          <input
                            id="settings-field-27"
                            style={inputStyle}
                            value={webGuiConfig.pwa_short_name}
                            onChange={(e) =>
                              setWebGuiConfig((c) =>
                                c
                                  ? { ...c, pwa_short_name: e.target.value }
                                  : c,
                              )
                            }
                            placeholder="BoxTeam"
                            maxLength={12}
                          />
                          <span style={subtextStyle}>
                            {t(language, "settings.pwaShortNameHelp")}
                          </span>
                        </div>
                      </div>
                    )}
                  </div>

                  <div
                    style={{ display: "flex", gap: 10, alignItems: "center" }}
                  >
                    <button
                      style={webGuiSaved ? successBtn : primaryBtn}
                      disabled={webGuiSaving}
                      onClick={saveWebGuiConfig}
                    >
                      {webGuiSaving
                        ? t(language, "common.saving")
                        : webGuiSaved
                          ? `✓ ${t(language, "common.saved")}`
                          : t(language, "settings.webInterfaceSave")}
                    </button>
                    <button
                      style={ghostBtn}
                      disabled={webGuiInitBusy}
                      onClick={saveAndInitWebGui}
                    >
                      {webGuiInitBusy
                        ? t(language, "settings.webInterfaceStarting")
                        : t(language, "settings.webInterfaceInitNow")}
                    </button>
                  </div>
                  {webGuiMessage && (
                    <div
                      style={{ ...subtextStyle, color: "var(--color-success)" }}
                    >
                      {webGuiMessage}
                    </div>
                  )}
                  {webGuiError && (
                    <div
                      style={{ ...subtextStyle, color: "var(--color-danger)" }}
                    >
                      {webGuiError}
                    </div>
                  )}
                </div>
              </SectionCard>
            )}

            {isTauri() && (
              <SectionCard
                group="system"
                keywords="almacenamiento base de datos ruta portable database storage path"
                icon={HardDrive}
                title={t(language, "settings.storage")}
                description={t(language, "settings.dbLocationDesc")}
                defaultOpen={false}
              >
                <div style={{ display: "grid", gap: 12 }}>
                  {isPortable ? (
                    <span style={subtextStyle}>
                      {t(language, "settings.portableMode")}
                    </span>
                  ) : (
                    <>
                      <div>
                        <div
                          style={{
                            fontSize: 12,
                            fontWeight: 700,
                            letterSpacing: "0.04em",
                            textTransform: "uppercase" as const,
                            color: "var(--color-text-muted)",
                            marginBottom: 6,
                          }}
                        >
                          {t(language, "settings.dbLocation")}
                        </div>
                        <div
                          style={{
                            padding: "0.65rem 0.9rem",
                            borderRadius: "var(--radius)",
                            border:
                              "1px solid color-mix(in srgb, var(--color-border) 78%, transparent)",
                            background:
                              "color-mix(in srgb, var(--color-surface-2) 84%, transparent)",
                            color: "var(--color-text)",
                            fontSize: 13,
                            fontFamily: "monospace",
                            wordBreak: "break-all",
                          }}
                        >
                          {dbDir || "…"}
                        </div>
                      </div>
                      <div
                        style={{ display: "flex", flexWrap: "wrap", gap: 10 }}
                      >
                        <button
                          onClick={changeDbPath}
                          disabled={storageBusy}
                          style={ghostBtn}
                        >
                          <AppIcon name="folder" size={15} />
                          {t(language, "settings.changeLocation")}
                        </button>
                        <button
                          onClick={resetDbPath}
                          disabled={storageBusy}
                          style={ghostBtn}
                        >
                          <AppIcon name="settings" size={15} />
                          {t(language, "settings.defaultLocation")}
                        </button>
                      </div>
                      {storageError && (
                        <span
                          style={{
                            ...subtextStyle,
                            color: "var(--color-danger)",
                          }}
                        >
                          {storageError}
                        </span>
                      )}
                      {storageNeedsRestart && (
                        <div
                          style={{
                            padding: "0.75rem 1rem",
                            borderRadius: "var(--radius)",
                            background:
                              "color-mix(in srgb, var(--color-warning) 14%, transparent)",
                            border:
                              "1px solid color-mix(in srgb, var(--color-warning) 40%, transparent)",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 12,
                            flexWrap: "wrap",
                          }}
                        >
                          <span
                            style={{
                              fontSize: 13,
                              color: "var(--color-warning)",
                              fontWeight: 600,
                            }}
                          >
                            Reinicia la app para usar la nueva ubicación.
                          </span>
                          <button
                            onClick={quitApp}
                            style={{
                              ...ghostBtn,
                              color: "var(--color-warning)",
                              border:
                                "1px solid color-mix(in srgb, var(--color-warning) 50%, transparent)",
                            }}
                          >
                            <AppIcon name="close" size={14} />
                            Salir ahora
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </SectionCard>
            )}

            <SectionCard
                group="notifications"
                keywords="telegram bot token chat id canal grupo avisos anuncios notifications channel"
                icon={Bell}
                anchor="telegram"
                title="Notificaciones"
                description={
                  canWrite
                    ? "Configura el canal de anuncios de subidas y tus avisos personales por Telegram."
                    : "Recibe avisos en tu Telegram personal cuando llegue contenido nuevo o tus descargas estén listas."
                }
                defaultOpen={false}
              >
                {/* Tab strip — only for users who can upload */}
                {canWrite && (
                  <div
                    style={{
                      display: "flex",
                      gap: 4,
                      marginBottom: 16,
                      borderBottom: "1px solid var(--color-border)",
                      paddingBottom: 0,
                    }}
                  >
                    {(["bot", "personal"] as const).map((tab) => (
                      <button
                        key={tab}
                        onClick={() => setNotifTab(tab)}
                        style={{
                          background: "none",
                          border: "none",
                          cursor: "pointer",
                          padding: "6px 14px",
                          fontSize: 13,
                          fontWeight: notifTab === tab ? 600 : 400,
                          color:
                            notifTab === tab
                              ? "var(--color-primary)"
                              : "var(--color-text-muted)",
                          borderBottom:
                            notifTab === tab
                              ? "2px solid var(--color-primary)"
                              : "2px solid transparent",
                          transition:
                            "color 0.15s ease, border-color 0.15s ease",
                          marginBottom: -1,
                        }}
                      >
                        {tab === "bot" ? "Canal de anuncios" : "Mi propio bot"}
                      </button>
                    ))}
                  </div>
                )}

                {/* Tab: Bot global (admin-only) */}
                {notifTab === "bot" && (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 14,
                    }}
                  >
                    {!canConfigureChannel && (
                      <span style={{ ...subtextStyle }}>
                        {t(language, "settings.telegramChannelAdminOnly")}
                      </span>
                    )}
                    {canConfigureChannel && (
                      <>
                        {(canUpload || !isTauri()) && (
                          <div
                            style={{
                              borderRadius: "var(--radius)",
                              border:
                                "1px solid color-mix(in srgb, var(--color-primary) 30%, var(--color-border))",
                              background:
                                "color-mix(in srgb, var(--color-primary) 6%, transparent)",
                              padding: "0.6rem 0.8rem",
                              display: "flex",
                              flexDirection: "column",
                              gap: 12,
                            }}
                          >
                            <button
                              type="button"
                              aria-expanded={showBotGuide}
                              onClick={() => setShowBotGuide((v) => !v)}
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 8,
                                background: "none",
                                border: "none",
                                padding: 0,
                                cursor: "pointer",
                                textAlign: "left",
                                fontSize: 13,
                                fontWeight: 600,
                                color: "var(--color-primary)",
                              }}
                            >
                              <CircleHelp size={15} aria-hidden="true" />
                              <span style={{ flex: 1 }}>
                                {showBotGuide
                                  ? t(language, "telegramGuide.toggleHide")
                                  : t(language, "telegramGuide.toggleShow")}
                              </span>
                              <span
                                aria-hidden="true"
                                style={{
                                  display: "flex",
                                  transform: showBotGuide
                                    ? "rotate(0deg)"
                                    : "rotate(-90deg)",
                                  transition: "transform 0.15s ease",
                                }}
                              >
                                <AppIcon name="chevron-down" size={14} />
                              </span>
                            </button>
                            {showBotGuide && (
                              <TelegramBotGuide language={language} />
                            )}
                          </div>
                        )}
                        <TelegramSetupWizard
                          language={language}
                          token={form.telegram_bot_token ?? ""}
                          chatId={form.telegram_chat_id ?? ""}
                          onTokenChange={(value) =>
                            setForm((f) =>
                              f ? { ...f, telegram_bot_token: value } : f,
                            )
                          }
                          onChatIdChange={(value) =>
                            setForm((f) =>
                              f ? { ...f, telegram_chat_id: value } : f,
                            )
                          }
                        />
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 16,
                          }}
                        >
                          <div>
                            <div
                              style={{
                                fontSize: 14,
                                fontWeight: 600,
                                color: "var(--color-text)",
                                marginBottom: 2,
                              }}
                            >
                              {t(language, "settings.telegramMark4k")}
                            </div>
                            <div style={subtextStyle}>
                              {t(language, "settings.telegramMark4kDesc")}
                            </div>
                          </div>
                          <Toggle
                            label={t(language, "settings.telegramMark4k")}
                            checked={form.telegram_mark_4k ?? true}
                            onChange={(value) =>
                              setForm((f) =>
                                f ? { ...f, telegram_mark_4k: value } : f,
                              )
                            }
                          />
                        </div>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 16,
                          }}
                        >
                          <div>
                            <div
                              style={{
                                fontSize: 14,
                                fontWeight: 600,
                                color: "var(--color-text)",
                                marginBottom: 2,
                              }}
                            >
                              {t(language, "settings.telegramSeasonFinale")}
                            </div>
                            <div style={subtextStyle}>
                              {t(language, "settings.telegramSeasonFinaleDesc")}
                            </div>
                          </div>
                          <Toggle
                            label={t(language, "settings.telegramSeasonFinale")}
                            checked={form.telegram_season_finale ?? true}
                            onChange={(value) =>
                              setForm((f) =>
                                f ? { ...f, telegram_season_finale: value } : f,
                              )
                            }
                          />
                        </div>
                      </>
                    )}
                  </div>
                )}

                {/* Tab: Mis avisos */}
                {notifTab === "personal" && (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 14,
                    }}
                  >
                    {notifLinkState === "unlinked" && (
                      <>
                        <span style={subtextStyle}>
                          Crea un bot en Telegram con @BotFather, copia su token
                          y pégalo aquí. Después abre Telegram, busca tu bot y
                          envíale cualquier mensaje para activarlo.
                        </span>
                        <div style={fieldStyle}>
                          <label style={labelStyle} htmlFor="settings-field-30">
                            Token de tu bot de Telegram
                          </label>
                          <input
                            id="settings-field-30"
                            style={inputStyle}
                            type="password"
                            value={personalBotToken}
                            onChange={(e) =>
                              setPersonalBotToken(e.target.value)
                            }
                            placeholder="1234567890:ABCdef..."
                            autoComplete="off"
                          />
                        </div>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 10,
                            flexWrap: "wrap",
                          }}
                        >
                          <button
                            onClick={handleLinkBot}
                            disabled={
                              notifLinkStatus === "linking" ||
                              !personalBotToken.trim()
                            }
                            style={{
                              ...ghostBtn,
                              opacity:
                                notifLinkStatus === "linking" ||
                                !personalBotToken.trim()
                                  ? 0.5
                                  : 1,
                            }}
                          >
                            {notifLinkStatus === "linking"
                              ? "Vinculando..."
                              : "Vincular bot"}
                          </button>
                          {notifLinkStatus === "error" && (
                            <span
                              style={{
                                fontSize: 12,
                                color: "var(--color-danger)",
                              }}
                            >
                              {notifLinkMsg}
                            </span>
                          )}
                        </div>
                      </>
                    )}

                    {notifLinkState === "linked" && personalSub && (
                      <>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                          }}
                        >
                          <AppIcon name="check" size={14} />
                          <span
                            style={{
                              fontSize: 13,
                              color: "var(--color-success)",
                            }}
                          >
                            Bot vinculado — Chat ID:{" "}
                            <strong>{personalSub.telegram_chat_id}</strong>
                          </span>
                        </div>
                        <div
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            gap: 10,
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 10,
                            }}
                          >
                            <span
                              style={{
                                fontSize: 13,
                                color: "var(--color-text)",
                              }}
                            >
                              Notificar nuevo contenido en la biblioteca
                            </span>
                            <Toggle label="Notificar nuevo contenido en la biblioteca"
                              checked={personalSub.notify_new_content}
                              onChange={(v) =>
                                handleUpdateSubPref("notify_new_content", v)
                              }
                            />
                          </div>
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 10,
                            }}
                          >
                            <span
                              style={{
                                fontSize: 13,
                                color: "var(--color-text)",
                              }}
                            >
                              Notificar cuando terminen mis descargas
                            </span>
                            <Toggle label="Notificar cuando terminen mis descargas"
                              checked={personalSub.notify_downloads}
                              onChange={(v) =>
                                handleUpdateSubPref("notify_downloads", v)
                              }
                            />
                          </div>
                        </div>
                        <div>
                          <button
                            onClick={handleRevokeSub}
                            style={{
                              ...ghostBtn,
                              color: "var(--color-danger)",
                              borderColor:
                                "color-mix(in srgb, var(--color-danger) 40%, transparent)",
                            }}
                          >
                            Desvincular bot
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </SectionCard>

            {(isTauri() || (user && user.role === "admin")) && (
              <SectionCard
                group="library"
                keywords="mantenimiento metadatos reemparejar puntuaciones borrar maintenance rematch ratings"
                icon={Wrench}
                title={t(language, "maintenance.title")}
                description={t(language, "maintenance.description")}
                defaultOpen={false}
              >
                <LibraryMaintenance language={language} />
              </SectionCard>
            )}

            {isTauri() && (
              <SectionCard
                group="system"
                keywords="actualizar actualizaciones version nueva instalar update updates new version install"
                icon={Sparkles}
                title={t(language, "updates.title")}
                description={t(language, "updates.description")}
              >
                <AppUpdatesSection language={language} currentVersion={appVersion} />
              </SectionCard>
            )}

            {(isTauri() || (user && user.role === "admin")) && (
            <SectionCard
              group="system"
              keywords="copia seguridad exportar importar restaurar backup export import restore"
              icon={ArchiveRestore}
              title={t(language, "settings.backupsTitle")}
              description={t(language, "settings.backupsDescription")}
              defaultOpen={false}
            >
              <div style={{ display: "grid", gap: 12 }}>
                {isTauri() ? (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                    <button
                      onClick={exportBackup}
                      disabled={backupBusy}
                      style={ghostBtn}
                    >
                      <AppIcon name="download" size={15} />
                      {t(language, "settings.exportBackup")}
                    </button>
                    <button
                      onClick={importBackup}
                      disabled={backupBusy}
                      style={ghostBtn}
                    >
                      <AppIcon name="folder" size={15} />
                      {t(language, "settings.importBackup")}
                    </button>
                  </div>
                ) : (
                  <WebBackupControls language={language} />
                )}
                <span style={subtextStyle}>
                  {t(language, "settings.backupsHelp")}
                </span>
                {backupMessage && (
                  <span
                    style={{ ...subtextStyle, color: "var(--color-success)" }}
                  >
                    {backupMessage}
                  </span>
                )}
                {backupError && (
                  <span
                    style={{ ...subtextStyle, color: "var(--color-danger)" }}
                  >
                    {backupError}
                  </span>
                )}
              </div>
            </SectionCard>
            )}

            {(isTauri() || (user && user.role === "admin")) && (
              <SettingsSlot
                group="system"
                title={t(language, "reset.sectionTitle")}
                description={t(language, "reset.sectionDescription")}
                keywords="reiniciar restablecer fabrica borrar biblioteca reset factory wipe"
              >
                <DangerZone language={language} onLibraryReset={onLibraryReset} />
              </SettingsSlot>
            )}
          </div>
          </SettingsNavContext.Provider>
        </div>
      </div>
      </div>

      {/* Save bar — only shown while there are unsaved changes (or right
          after saving, to confirm). Full-width sibling of the scroll area so
          the divider runs edge-to-edge. */}
      {(isDirty || saving || saved) && (
        <div
          role="region"
          aria-label={t(language, "common.save")}
          style={{
            padding: isMobile ? "0.75rem 1rem" : "0.875rem 1.5rem",
            borderTop:
              "1px solid color-mix(in srgb, var(--color-primary) 35%, var(--color-border))",
            background:
              "color-mix(in srgb, var(--color-primary) 7%, var(--color-surface))",
            display: "flex",
            flexDirection: isMobile ? "column" : "row",
            alignItems: isMobile ? "stretch" : "center",
            justifyContent: "space-between",
            gap: isMobile ? 10 : 12,
            flexShrink: 0,
          }}
        >
          <div
            aria-live="polite"
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              fontSize: 13,
              fontWeight: 600,
              color: "var(--color-text)",
            }}
          >
            <span
              aria-hidden="true"
              style={{
                width: 8,
                height: 8,
                borderRadius: 999,
                background: isDirty
                  ? "var(--color-warning)"
                  : "var(--color-success)",
                flexShrink: 0,
              }}
            />
            {isDirty
              ? changedFields === 1
                ? t(language, "settings.unsavedChangesOne")
                : t(language, "settings.unsavedChanges", {
                    count: changedFields,
                  })
              : t(language, "common.saved")}
          </div>

          <div
            style={{
              display: "flex",
              gap: 8,
              flexWrap: isMobile ? "nowrap" : "wrap",
              justifyContent: isMobile ? "stretch" : "flex-end",
              width: isMobile ? "100%" : undefined,
            }}
          >
            {isDirty && (
              <button
                type="button"
                onClick={() => setForm(savedForm)}
                disabled={saving}
                style={{
                  ...ghostBtn,
                  flex: isMobile ? "0 0 auto" : undefined,
                }}
              >
                {t(language, "settings.discardChanges")}
              </button>
            )}
            <button
              type="button"
              onClick={saveConfig}
              disabled={saving || !isDirty}
              style={{
                ...footerSecondaryBtn,
                flex: isMobile ? "0 0 auto" : undefined,
              }}
            >
              <AppIcon name="check" size={15} />
              {saved
                ? t(language, "common.saved")
                : saving
                  ? t(language, "common.saving")
                  : t(language, "common.save")}
            </button>
            <button
              type="button"
              onClick={saveAndReindex}
              disabled={saving || !isDirty}
              style={{
                ...footerPrimaryBtn,
                flex: isMobile ? "1 1 auto" : undefined,
              }}
            >
              <AppIcon name="refresh" size={15} />
              {t(language, "settings.saveAndReindex")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
