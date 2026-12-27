import { useEffect, useRef } from "react";

export interface SectionTab<T extends string> {
  id: T;
  label: string;
  count?: number;
}

interface SectionTabsProps<T extends string> {
  label: string;
  tabs: SectionTab<T>[];
  active: T;
  onChange: (id: T) => void;
}

/** The sections inside a menu entry (Todo, Películas…), in one row that
 *  scrolls sideways when it doesn't fit. */
export default function SectionTabs<T extends string>({ label, tabs, active, onChange }: SectionTabsProps<T>) {
  const row = useRef<HTMLElement | null>(null);
  // Opened from elsewhere, the active one can be out of sight. scrollLeft
  // and not scrollIntoView, which would also move the page.
  useEffect(() => {
    const el = row.current;
    const on = el?.querySelector<HTMLElement>("[aria-current]");
    if (el && on) el.scrollLeft = on.offsetLeft - (el.clientWidth - on.offsetWidth) / 2;
  }, [active]);
  return (
    <nav ref={row} className="section-tabs" aria-label={label}>
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          className="section-tab"
          aria-current={tab.id === active ? "page" : undefined}
          onClick={() => onChange(tab.id)}
        >
          {tab.label}
          {tab.count !== undefined && <span className="section-tab-count">{tab.count}</span>}
        </button>
      ))}
    </nav>
  );
}
