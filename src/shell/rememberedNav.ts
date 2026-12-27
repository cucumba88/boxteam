/** Sections that depend on the server: the menu draws them from the start if
 *  they were there last time, instead of pushing the rest when it answers. */
type Section = "peticiones" | "uploads";
const key = (section: Section) => `boxteam:nav-${section}`;

export function wasVisible(section: Section): boolean {
  try {
    return localStorage.getItem(key(section)) === "1";
  } catch {
    return false;
  }
}

export function rememberVisible(section: Section, visible: boolean): void {
  try {
    if (visible) localStorage.setItem(key(section), "1");
    else localStorage.removeItem(key(section));
  } catch {
    /* storage off */
  }
}
