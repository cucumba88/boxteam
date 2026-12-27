import { ReactNode, useEffect, useState } from "react";
import {
  ChevronsLeft,
  ChevronsRight,
  Settings as SettingsIcon,
  Users,
  type LucideIcon,
} from "lucide-react";
import BoxTeamMark from "../components/BoxTeamMark";

const COLLAPSED_KEY = "boxteam.sidebar.collapsed";

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

function writeCollapsed(value: boolean): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, value ? "1" : "0");
  } catch {
    // ignore
  }
}

export interface SidebarItem {
  id: string;
  label: string;
  icon: LucideIcon;
  count?: number;
  /** Show the count even when it is 0 (library sections, so an empty
   *  section reads "0" instead of looking like it has no counter). */
  showZero?: boolean;
  active: boolean;
  onSelect: () => void;
}

export interface SidebarSection {
  id: string;
  label?: string;
  items: SidebarItem[];
}

interface Props {
  sections: SidebarSection[];
  onOpenSettings: () => void;
  settingsLabel: string;
  /** When true, the Settings button gets the active accent (the user is on
   *  the Settings page). The library tabs should appear unselected. */
  settingsActive?: boolean;
  /** Web admins: the user management, over the Settings button. */
  users?: { label: string; active: boolean; onOpen: () => void };
  /** Optional footer slot — theme button, user avatar menu. */
  footerSlot?: ReactNode;
  /**
   * When the sidebar is collapsed, the wide footerSlot doesn't fit. Provide
   * a single compact element (typically just the avatar button) to keep
   * essential profile / menu access reachable.
   */
  collapsedFooterSlot?: ReactNode;
  /** Next to the wordmark; under the arrow when collapsed (the bell). */
  headerSlot?: ReactNode;
}

export default function AppSidebar({
  sections,
  onOpenSettings,
  settingsLabel,
  settingsActive = false,
  users,
  footerSlot,
  collapsedFooterSlot,
  headerSlot,
}: Props) {
  const [collapsed, setCollapsed] = useState<boolean>(() => readCollapsed());

  useEffect(() => {
    writeCollapsed(collapsed);
  }, [collapsed]);

  return (
    <aside className={`shell-sidebar${collapsed ? " collapsed" : ""}`}>
      <div className="shell-sidebar-header">
        {!collapsed && (
          <span className="shell-sidebar-wordmark" aria-label="BoxTeam">
            <BoxTeamMark size={22} />
            <span>BoxTeam</span>
          </span>
        )}
        {!collapsed && headerSlot && <span className="shell-sidebar-header-slot">{headerSlot}</span>}
        <button
          type="button"
          className="shell-sidebar-collapse"
          onClick={() => setCollapsed((c) => !c)}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {collapsed ? (
            <ChevronsRight size={16} strokeWidth={2.2} aria-hidden="true" />
          ) : (
            <ChevronsLeft size={16} strokeWidth={2.2} aria-hidden="true" />
          )}
        </button>
        {collapsed && headerSlot}
      </div>

      {sections.map((section) => (
        <div key={section.id} className="shell-sidebar-section">
          {section.label && <div className="shell-sidebar-section-label">{section.label}</div>}
          {section.items.map((item) => {
            const Icon = item.icon;
            // When Settings is open we suppress the library/transfer active
            // accent so the sidebar reflects "you're on Settings now".
            const active = !settingsActive && item.active;
            return (
              <button
                key={item.id}
                type="button"
                className={`shell-sidebar-item${active ? " active" : ""}`}
                aria-current={active ? "page" : undefined}
                onClick={item.onSelect}
                title={collapsed ? item.label : undefined}
              >
                <span className="shell-sidebar-item-icon">
                  <Icon size={18} strokeWidth={active ? 2.4 : 2.0} aria-hidden="true" />
                </span>
                <span className="shell-sidebar-item-label">{item.label}</span>
                {item.count !== undefined &&
                  (item.count > 0 || item.showZero) && (
                  <span className="shell-sidebar-item-count">{item.count}</span>
                )}
              </button>
            );
          })}
        </div>
      ))}

      <div className="shell-sidebar-spacer" />

      <div className="shell-sidebar-footer">
        {users && (
          <button
            type="button"
            className={`shell-sidebar-item${users.active ? " active" : ""}`}
            aria-current={users.active ? "page" : undefined}
            onClick={users.onOpen}
            title={collapsed ? users.label : undefined}
          >
            <span className="shell-sidebar-item-icon">
              <Users size={18} strokeWidth={users.active ? 2.4 : 2.0} aria-hidden="true" />
            </span>
            <span className="shell-sidebar-item-label">{users.label}</span>
          </button>
        )}
        {collapsed ? (
          <>
            {/* Collapsed: stack the icon-only settings button and any
                compact footer slot vertically; both stay reachable at 64px. */}
            <button
              type="button"
              className={`shell-sidebar-item${settingsActive ? " active" : ""}`}
              onClick={onOpenSettings}
              title={settingsLabel}
              aria-label={settingsLabel}
            >
              <span className="shell-sidebar-item-icon">
                <SettingsIcon
                  size={18}
                  strokeWidth={settingsActive ? 2.4 : 2.0}
                  aria-hidden="true"
                />
              </span>
            </button>
            {collapsedFooterSlot && (
              <div
                className="shell-sidebar-footer-row"
                style={{ justifyContent: "center" }}
              >
                {collapsedFooterSlot}
              </div>
            )}
          </>
        ) : (
          /* Expanded: one row → Settings | Theme (desktop) | avatar (web). */
          <div
            className="shell-sidebar-footer-row"
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              flexWrap: "wrap",
            }}
          >
            <button
              type="button"
              onClick={onOpenSettings}
              title={settingsLabel}
              aria-label={settingsLabel}
              className={settingsActive ? "active" : ""}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                padding: "6px 12px",
                borderRadius: 999,
                border: "none",
                background: settingsActive
                  ? "color-mix(in srgb, var(--color-primary) 18%, transparent)"
                  : "color-mix(in srgb, var(--color-surface) 70%, transparent)",
                color: settingsActive
                  ? "var(--color-primary)"
                  : "var(--color-text)",
                fontSize: 12.5,
                fontWeight: 600,
                cursor: "pointer",
                fontFamily: "inherit",
                flex: 1,
                minWidth: 0,
                justifyContent: "flex-start",
              }}
            >
              <SettingsIcon
                size={15}
                strokeWidth={settingsActive ? 2.4 : 2.0}
                aria-hidden="true"
              />
              <span
                style={{
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {settingsLabel}
              </span>
            </button>
            {footerSlot}
          </div>
        )}
      </div>
    </aside>
  );
}
