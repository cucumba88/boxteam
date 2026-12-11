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

/** Platforms of a title that have a logo to show, in chip order first. */
export function visibleProviders(ids: number[] | undefined, providers: Map<number, DiscoverProvider>, order: number[]): number[] {
  const known = (ids ?? []).filter((id) => providers.get(id)?.logo_path || PROVIDER_BY_ID.has(id));
  const rank = (id: number) => {
    const i = order.indexOf(id);
    return i === -1 ? order.length : i;
  };
  return known.sort((a, b) => rank(a) - rank(b));
}
