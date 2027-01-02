import { useMemo } from "react";
import PlatformLogo from "../../components/PlatformLogo";
import type { MediaItem } from "../../hooks/useIndexing";
import { countriesShort, countriesText } from "../../utils/countries";
import { parseProviders, PROVIDER_BY_ID } from "../../utils/providers";
import PlatformBadge from "../discover/PlatformBadge";
import type { DiscoverProvider } from "../discover/types";
import { useDiscoverProviders } from "../discover/useDiscoverRow";

export interface ItemPlatform {
  id: number;
  /** "Netflix · España". */
  label: string;
  /** "Netflix (España y 33 países más)". */
  title: string;
}

/** Where a library title is, with the country. The app's own platforms, and
 *  any other when only other countries have it. */
export function itemPlatforms(
  item: Pick<MediaItem, "tmdb_watch_providers" | "tmdb_watch_countries">,
  providers: Map<number, DiscoverProvider>,
  es: boolean,
): ItemPlatform[] {
  return parseProviders(item.tmdb_watch_providers).flatMap((id) => {
    // Looked up when only Spain counted.
    const at = item.tmdb_watch_countries?.[id] ?? { countries: ["ES"], total: 1 };
    const name = PROVIDER_BY_ID.get(id)?.name ?? (at.countries[0] === "ES" ? undefined : providers.get(id)?.provider_name);
    return name ? [{ id, label: `${name} · ${countriesShort(at, es)}`, title: `${name} (${countriesText(at, es)})` }] : [];
  });
}

/** The same for the details, and how to draw each logo. */
export function useItemPlatforms(item: MediaItem, es: boolean) {
  const providers = useDiscoverProviders();
  const platforms = useMemo(() => itemPlatforms(item, providers, es), [item, providers, es]);
  const logo = (id: number, size: number) =>
    PROVIDER_BY_ID.has(id) ? <PlatformLogo providerId={id} size={size} /> : <PlatformBadge providerId={id} providers={providers} size={size} />;
  return { platforms, logo };
}
