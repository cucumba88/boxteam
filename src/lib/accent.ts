import { readPrefs } from "../utils/userPrefs";

/** Puts the chosen colour on the page (the values are in `index.css`). */
function apply() {
  document.documentElement.setAttribute("data-accent", readPrefs().accent);
}

// On import, before the first paint.
if (typeof window !== "undefined" && typeof document !== "undefined") {
  apply();
  window.addEventListener("boxteam-prefs-changed", apply);
  window.addEventListener("storage", apply);
}
