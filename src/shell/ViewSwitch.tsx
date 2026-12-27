import type { LucideIcon } from "lucide-react";

export interface ViewMode {
  id: string;
  label: string;
  icon: LucideIcon;
  active: boolean;
  select: () => void;
}

/** Grouped / files (or series / episodes); icons only unless `labeled`. */
export default function ViewSwitch({ label, modes, labeled = false }: { label: string; modes: ViewMode[]; labeled?: boolean }) {
  return (
    <div className="view-switch" role="group" aria-label={label}>
      {modes.map((mode) => (
        <button key={mode.id} type="button" aria-pressed={mode.active} aria-label={mode.label} title={mode.label} onClick={mode.select}>
          <mode.icon size={15} strokeWidth={2.2} aria-hidden="true" />
          {labeled && mode.label}
        </button>
      ))}
    </div>
  );
}
