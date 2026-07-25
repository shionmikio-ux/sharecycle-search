// Free-text place search via OpenStreetMap Nominatim, used as a fallback
// when the query does not match any loaded station name/address.
// Note: Nominatim's public instance is rate-limited (~1 req/sec) and meant
// for light personal use; swap in a commercial geocoder for real traffic.
export async function geocodePlace(query) {
  const url = new URL('https://nominatim.openstreetmap.org/search')
  url.searchParams.set('q', query)
  url.searchParams.set('format', 'json')
  url.searchParams.set('limit', '1')
  url.searchParams.set('countrycodes', 'jp')

  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
  })
  if (!res.ok) return null
  const results = await res.json()
  if (!results.length) return null
  return { lat: Number(results[0].lat), lon: Number(results[0].lon), label: results[0].display_name }
}
