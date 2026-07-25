export const SERVICES = [
  {
    id: 'hellocycling',
    label: 'HELLO CYCLING',
    className: 'hellocycling',
    color: '#ff6b3d',
    base: 'https://api-public.odpt.org/api/v4/gbfs/hellocycling',
  },
  {
    id: 'docomo',
    label: 'ドコモ・バイクシェア',
    className: 'docomo',
    color: '#1f6feb',
    base: 'https://api-public.odpt.org/api/v4/gbfs/docomo-cycle',
  },
]

async function fetchJson(url) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url} -> ${res.status}`)
  return res.json()
}

async function fetchStatusById(service) {
  const statusJson = await fetchJson(`${service.base}/station_status.json`)
  const statusById = new Map()
  for (const s of statusJson.data.stations) {
    statusById.set(s.station_id, s)
  }
  return statusById
}

// Fetches station_information + station_status for one service and merges
// them into a flat array of station records keyed by station_id.
export async function fetchServiceStations(service) {
  const [infoJson, statusById] = await Promise.all([
    fetchJson(`${service.base}/station_information.json`),
    fetchStatusById(service),
  ])

  return infoJson.data.stations.map((info) => {
    const status = statusById.get(info.station_id) || {}
    return {
      id: `${service.id}:${info.station_id}`,
      stationId: info.station_id,
      service: service.id,
      name: info.name,
      address: info.address || '',
      lat: info.lat,
      lon: info.lon,
      capacity: Number(info.vehicle_capacity ?? info.capacity ?? 0),
      rentUrl: info.rental_uris?.web || null,
      bikesAvailable: status.num_bikes_available ?? null,
      docksAvailable: status.num_docks_available ?? null,
      isRenting: status.is_renting !== 0,
    }
  })
}

export async function fetchAllStations(onServiceLoaded) {
  const results = await Promise.all(
    SERVICES.map(async (service) => {
      const stations = await fetchServiceStations(service)
      onServiceLoaded?.(service, stations)
      return stations
    })
  )
  return results.flat()
}

// Lightweight refresh: re-fetches only station_status (a few hundred KB)
// instead of re-downloading the multi-MB station_information feed, and
// updates the given station objects in place.
export async function refreshStationStatus(stations) {
  const statusByService = new Map(
    await Promise.all(SERVICES.map(async (service) => [service.id, await fetchStatusById(service)]))
  )

  for (const station of stations) {
    const status = statusByService.get(station.service)?.get(station.stationId)
    if (!status) continue
    station.bikesAvailable = status.num_bikes_available ?? null
    station.docksAvailable = status.num_docks_available ?? null
    station.isRenting = status.is_renting !== 0
  }
}
