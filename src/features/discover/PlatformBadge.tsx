import PlatformLogo, { bundledLogoUrl } from "../../components/PlatformLogo";
import { PROVIDER_BY_ID } from "../../utils/providers";
import { TMDB_LOGO, type DiscoverItem, type DiscoverProvider } from "./types";

interface PlatformBadgeProps {
  providerId: number;
  /** TMDB's platforms by id (logos); empty until loaded. */
  providers: Map<number, DiscoverProvider>;
  size: number;
}

/** A platform's TMDB logo (bundled copy when we have it), or the app's own glyph when TMDB has none. */
export default function PlatformBadge({ providerId, providers, size }: PlatformBadgeProps) {
  const tmdb = providers.get(providerId);
  const name = tmdb?.provider_name ?? PROVIDER_BY_ID.get(providerId)?.name ?? "";
  // Bundled copy first (no network), then TMDB's live logo.
  const src = bundledLogoUrl(providerId) ?? (tmdb?.logo_path ? `${TMDB_LOGO}${tmdb.logo_path}` : undefined);
  if (src) {
    return (
      <img
        src={src}
        alt={name}
        title={name}
        width={size}
        height={size}
        loading="lazy"
        style={{
          width: size,
          height: size,
          borderRadius: Math.round(size * 0.24),
          display: "block",
          flexShrink: 0,
          boxShadow: "0 1px 4px rgba(0,0,0,0.35)",
        }}
      />
    );
  }
  if (!PROVIDER_BY_ID.has(providerId)) return null;
  return (
    <span
      title={name}
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.24),
        background: "rgba(0,0,0,0.7)",
        color: "#fff",
        flexShrink: 0,
      }}
    >
      <PlatformLogo providerId={providerId} size={Math.round(size * 0.58)} />
    </span>
  );
}

/** A title's platforms that the page knows (the chips), each once, in
 *  chip order. Others (niche services) aren't shown on posters, except for a
 *  title that only other countries have: it would look like nobody has it. */
export function visibleProviders(item: Pick<DiscoverItem, "providers" | "countries">, providers: Map<number, DiscoverProvider>, order: number[]): number[] {
  const ids = item.providers ?? [];
  const known = order.filter((id) => ids.includes(id));
  if (known.length > 0) return known;
  return ids.filter((id) => providers.has(id) && item.countries?.[id] && item.countries[id].countries[0] !== "ES");
}
