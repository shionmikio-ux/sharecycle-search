// Real road-network routing via the FOSSGIS public OSRM instance
// (https://routing.openstreetmap.de), which offers separate bike/foot/car
// profiles with worldwide coverage and no API key. It's a shared public
// resource meant for light use — swap in a self-hosted OSRM or a commercial
// routing API for production-scale traffic.
const PROFILE_BASE = {
  bike: 'https://routing.openstreetmap.de/routed-bike/route/v1/bike',
  foot: 'https://routing.openstreetmap.de/routed-foot/route/v1/foot',
}

// Returns { distanceMeters, durationMinutes, path: [[lat, lon], ...] } or
// null if the route could not be fetched (network error, no route found).
export async function fetchOsrmRoute(profile, from, to) {
  const base = PROFILE_BASE[profile]
  if (!base) throw new Error(`unknown OSRM profile: ${profile}`)

  const url = `${base}/${from.lon},${from.lat};${to.lon},${to.lat}?overview=full&geometries=geojson`

  try {
    const res = await fetch(url)
    if (!res.ok) return null
    const data = await res.json()
    if (data.code !== 'Ok' || !data.routes?.length) return null

    const route = data.routes[0]
    return {
      distanceMeters: route.distance,
      durationMinutes: route.duration / 60,
      path: route.geometry.coordinates.map(([lon, lat]) => [lat, lon]),
    }
  } catch {
    return null
  }
}
