import type { ReactNode } from "react";
import MediaCard from "../../components/MediaCard";
import type { MediaItem } from "../../hooks/useIndexing";
import { useIsMobile } from "../../hooks/useIsMobile";
import { POSTER_LAYOUT } from "../../lib/posterSize";
import { SidebarMenu, type SidebarSection } from "../../shell/AppSidebar";
import { MobileTabBar, MoreSections, type MobileNavItem } from "../../shell/MobileNav";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { usePrefs } from "../../utils/userPrefs";
import "./previews.css";

// What the choices do, drawn with the app's own menu and posters: when those
// change, so do these.

/** A menu as it would look, before choosing it. */
export interface MenuLook {
  sections: SidebarSection[];
  bar: MobileNavItem[];
  more: MobileNavItem[];
}

const none = () => {};

/** Only to look at: smaller, and out of reach of keys and screen readers. */
function Preview({ className, children }: { className: string; children: ReactNode }) {
  return (
    <div className={`preview ${className}`} aria-hidden="true" inert>
      {children}
    </div>
  );
}

/** As if they were in «Biblioteca», wherever the preview is opened from. */
const inLibrary = <T extends { id: string }>(items: T[]) => items.map((item) => ({ ...item, active: item.id === "library" }));

export function MenuPreview({ look }: { look: MenuLook }) {
  return (
    <Preview className="preview-menu">
      <SidebarMenu sections={look.sections.map((section) => ({ ...section, items: inLibrary(section.items) }))} />
    </Preview>
  );
}

/** `unfolded`: with what «Más» has inside. */
export function BarPreview({ language, look, unfolded }: { language: AppLanguage; look: MenuLook; unfolded: boolean }) {
  return (
    <Preview className="preview-bar">
      {unfolded && look.more.length > 0 && (
        <div className="preview-more">
          <MoreSections items={inLibrary(look.more)} />
        </div>
      )}
      <MobileTabBar language={language} items={inLibrary(look.bar)} moreActive={false} moreOpen={false} onMore={none} />
    </Preview>
  );
}

function Posters({ language, samples }: { language: AppLanguage; samples: MediaItem[] }) {
  const { posterSize, posterInfo } = usePrefs();
  const isMobile = useIsMobile();
  const { min, phoneColumns } = POSTER_LAYOUT[posterSize];
  return (
    <div
      className="preview-posters"
      style={{ gridTemplateColumns: isMobile ? `repeat(${phoneColumns}, minmax(0, 1fr))` : `repeat(auto-fill, minmax(${min}px, 1fr))` }}
    >
      {samples.map((item) => (
        <MediaCard
          key={item.id}
          item={item}
          language={language}
          hideEpisodeBadge
          showFileSize
          disableQuickAction
          compact={isMobile ? phoneColumns > 2 : posterSize === "small"}
          tiny={isMobile && phoneColumns > 3}
          large={posterSize === "large"}
          info={posterInfo}
          onDownload={none}
        />
      ))}
    </div>
  );
}

/** What opening the app would show. */
export function StartPreview({ children }: { children: ReactNode }) {
  return <Preview className="preview-start">{children}</Preview>;
}

export function LibraryPreview(props: { language: AppLanguage; samples: MediaItem[] }) {
  return <StartPreview><Posters {...props} /></StartPreview>;
}

/** One row of the library, with their own titles. */
export function PosterPreview(props: { language: AppLanguage; samples: MediaItem[] }) {
  if (props.samples.length === 0) return null;
  return (
    <Preview className="preview-row">
      <Posters {...props} />
    </Preview>
  );
}

/** The app in small, for the theme and the colour. */
export function AppPreview({ look, ...props }: { language: AppLanguage; samples: MediaItem[]; look: MenuLook }) {
  const isMobile = useIsMobile();
  return (
    <Preview className="preview-app">
      {!isMobile && <SidebarMenu sections={look.sections.map((section) => ({ ...section, items: inLibrary(section.items) }))} />}
      <Posters {...props} />
      {isMobile && <MobileTabBar language={props.language} items={inLibrary(look.bar)} moreActive={false} moreOpen={false} onMore={none} />}
    </Preview>
  );
}
