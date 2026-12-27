import type { LucideIcon } from "lucide-react";

export interface ViewMode {
  id: string;
  label: string;
  icon: LucideIcon;
  active: boolean;
  select: () => void;
}

/** Grouped / files (or series / episodes); with its name, or people take it for lost. */
export default function ViewSwitch({ label, modes }: { label: string; modes: ViewMode[] }) {
  return (
    <div className="view-switch" role="group" aria-label={label}>
      {modes.map((mode) => (
        <button key={mode.id} type="button" aria-pressed={mode.active} onClick={mode.select}>
          <mode.icon size={15} strokeWidth={2.2} aria-hidden="true" />
          {mode.label}
        </button>
      ))}
    </div>
  );
}
