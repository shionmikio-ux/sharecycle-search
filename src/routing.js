import { fetchOsrmRoute } from './osrm.js'

const WALK_SPEED_KMH = 4.8
const BIKE_SPEED_KMH = 15
// Straight-line distance underestimates actual road/path distance; used as a
// fallback when the OSRM routing request fails (offline, rate-limited, etc).
const ROAD_FACTOR = 1.3

export function haversineMeters(a, b) {
  const R = 6371000
  const p1 = (a.lat * Math.PI) / 180
  const p2 = (b.lat * Math.PI) / 180
  const dPhi = ((b.lat - a.lat) * Math.PI) / 180
  const dLambda = ((b.lon - a.lon) * Math.PI) / 180
  const x = Math.sin(dPhi / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dLambda / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(x))
}

function minutesFor(distanceMeters, speedKmh) {
  return (distanceMeters / 1000 / speedKmh) * 60
}

// How many nearby stations (per side) to actually compare with real OSRM
// routing. The straight-line-nearest port isn't always the fastest overall
// route (e.g. it may sit across a river from the best bike path), so a
// handful of candidates are evaluated instead of just picking #1.
const CANDIDATE_COUNT = 3

// Up to `count` nearest stations to `point` that currently have a usable
// bike/dock, restricted to the services the caller allows (checkbox state).
// Sorted by straight-line distance ascending (cheap, used only to shortlist
// candidates before the more expensive OSRM calls).
export function findNearestStations(point, stations, { requireBikes, requireDocks, allowedServices, count = CANDIDATE_COUNT }) {
  const candidates = []
  for (const station of stations) {
    if (!allowedServices.has(station.service)) continue
    if (station.isRenting === false) continue
    if (requireBikes && !station.bikesAvailable) continue
    if (requireDocks && !station.docksAvailable) continue
    const straightDistanceMeters = haversineMeters(point, { lat: station.lat, lon: station.lon })
    candidates.push({ station, straightDistanceMeters })
  }
  candidates.sort((a, b) => a.straightDistanceMeters - b.straightDistanceMeters)
  return candidates.slice(0, count)
}

// Resolves one leg via real road-network routing (OSRM), falling back to a
// straight-line estimate if the request fails. `straightDistanceMeters` is
// the already-computed haversine distance so the fallback doesn't recompute it.
async function resolveLeg(profile, speedKmh, from, to, straightDistanceMeters) {
  const osrm = await fetchOsrmRoute(profile, from, to)
  if (osrm) {
    return {
      distanceMeters: osrm.distanceMeters,
      minutes: osrm.durationMinutes,
      path: osrm.path,
      estimated: false,
    }
  }
  const distanceMeters = straightDistanceMeters * ROAD_FACTOR
  return {
    distanceMeters,
    minutes: minutesFor(distanceMeters, speedKmh),
    path: null,
    estimated: true,
  }
}

// Builds a walk -> bike -> walk itinerary between two geocoded points, using
// real road/path routing (OSRM) for each leg when available. Rather than
// locking in the single nearest port on each side, it shortlists a few
// candidates per side, resolves each candidate's walk leg once, then checks
// every origin x destination pairing's bike leg and keeps whichever full
// itinerary has the lowest total time.
export async function buildRoute(origin, destination, stations, allowedServices) {
  const originCandidates = findNearestStations(origin, stations, {
    requireBikes: true,
    requireDocks: false,
    allowedServices,
  })
  const destCandidates = findNearestStations(destination, stations, {
    requireBikes: false,
    requireDocks: true,
    allowedServices,
  })
  if (!originCandidates.length || !destCandidates.length) return null

  const originWalks = await Promise.all(
    originCandidates.map(async (candidate) => ({
      candidate,
      leg: await resolveLeg(
        'foot',
        WALK_SPEED_KMH,
        origin,
        { lat: candidate.station.lat, lon: candidate.station.lon },
        candidate.straightDistanceMeters
      ),
    }))
  )
  const destWalks = await Promise.all(
    destCandidates.map(async (candidate) => ({
      candidate,
      leg: await resolveLeg(
        'foot',
        WALK_SPEED_KMH,
        { lat: candidate.station.lat, lon: candidate.station.lon },
        destination,
        candidate.straightDistanceMeters
      ),
    }))
  )

  let pairs = []
  for (const ow of originWalks) {
    for (const dw of destWalks) {
      if (ow.candidate.station.id === dw.candidate.station.id) continue
      pairs.push([ow, dw])
    }
  }
  // If every shortlisted candidate coincides on both sides (origin and
  // destination are very close together), allow a same-station itinerary
  // rather than failing outright.
  if (pairs.length === 0) {
    for (const ow of originWalks) {
      for (const dw of destWalks) {
        pairs.push([ow, dw])
      }
    }
  }

  const bikeLegs = await Promise.all(
    pairs.map(([ow, dw]) => {
      const from = { lat: ow.candidate.station.lat, lon: ow.candidate.station.lon }
      const to = { lat: dw.candidate.station.lat, lon: dw.candidate.station.lon }
      return resolveLeg('bike', BIKE_SPEED_KMH, from, to, haversineMeters(from, to))
    })
  )

  let best = null
  pairs.forEach(([ow, dw], i) => {
    const bike = bikeLegs[i]
    const totalMinutes = ow.leg.minutes + bike.minutes + dw.leg.minutes
    if (!best || totalMinutes < best.totalMinutes) {
      best = {
        originStation: ow.candidate.station,
        destStation: dw.candidate.station,
        walk1: ow.leg,
        bike,
        walk2: dw.leg,
        totalMinutes,
      }
    }
  })

  return best
}
