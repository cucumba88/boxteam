import PlatformLogo from "../../components/PlatformLogo";
import { PROVIDER_BY_ID } from "../../utils/providers";
import { TMDB_LOGO, type DiscoverProvider } from "./types";

interface PlatformBadgeProps {
  providerId: number;
  /** TMDB's platforms by id (logos); empty until loaded. */
  providers: Map<number, DiscoverProvider>;
  size: number;
}

/** A platform's TMDB logo, or the app's own glyph when TMDB has none. */
export default function PlatformBadge({ providerId, providers, size }: PlatformBadgeProps) {
  const tmdb = providers.get(providerId);
  const name = tmdb?.provider_name ?? PROVIDER_BY_ID.get(providerId)?.name ?? "";
  if (tmdb?.logo_path) {
    return (
      <img
        src={`${TMDB_LOGO}${tmdb.logo_path}`}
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
 *  chip order. Others (rentals, niche services) aren't shown on posters. */
export function visibleProviders(ids: number[] | undefined, _providers: Map<number, DiscoverProvider>, order: number[]): number[] {
  return order.filter((id) => ids?.includes(id));
}
