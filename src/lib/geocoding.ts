const geocodeCache = new Map<string, string | null>();
const GEOCODE_TIMEOUT_MS = 4_000;

interface NominatimAddress {
  suburb?: string;
  neighbourhood?: string;
  city_district?: string;
  city?: string;
  town?: string;
  village?: string;
  municipality?: string;
  state?: string;
  country?: string;
}

/**
 * Resolves coordinates into a privacy-friendly general place label (e.g. "Guadalajara, Jalisco").
 * Never returns exact street addresses or raw coordinates.
 */
export async function reverseGeocodeGeneralPlace(latitude: number, longitude: number): Promise<string | null> {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;

  // Coarse ~1 km grid cache key for privacy and low external request volume
  const roundedLat = Number(latitude.toFixed(2));
  const roundedLon = Number(longitude.toFixed(2));
  const cacheKey = `${roundedLat},${roundedLon}`;
  if (geocodeCache.has(cacheKey)) {
    return geocodeCache.get(cacheKey) ?? null;
  }

  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(String(roundedLat))}&lon=${encodeURIComponent(String(roundedLon))}&zoom=12&addressdetails=1`;
    const response = await fetch(url, {
      headers: {
        "Accept-Language": "es,en;q=0.7",
        "User-Agent": "MementoApp/1.0 (+https://memento.myuspot.org)",
      },
      signal: AbortSignal.timeout(GEOCODE_TIMEOUT_MS),
    });
    if (!response.ok) {
      geocodeCache.set(cacheKey, null);
      return null;
    }

    const body = (await response.json().catch(() => null)) as { address?: NominatimAddress } | null;
    const addr = body?.address;
    if (!addr) {
      geocodeCache.set(cacheKey, null);
      return null;
    }

    const locality = addr.city || addr.town || addr.village || addr.municipality || addr.suburb || addr.neighbourhood;
    const region = addr.state || addr.country;
    const parts = [locality, region].filter((part): part is string => Boolean(part && part.trim()));
    const uniqueParts = [...new Set(parts.map((p) => p.trim()))];
    const label = uniqueParts.slice(0, 2).join(", ").slice(0, 120) || null;
    geocodeCache.set(cacheKey, label);
    return label;
  } catch {
    return null;
  }
}
