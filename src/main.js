import './style.css'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import 'leaflet.markercluster'
import 'leaflet.markercluster/dist/MarkerCluster.css'
import 'leaflet.markercluster/dist/MarkerCluster.Default.css'
import { SERVICES, fetchAllStations, refreshStationStatus } from './gbfs.js'
import { geocodePlace } from './geocode.js'
import { buildRoute } from './routing.js'

const REFRESH_INTERVAL_MS = 90_000
// 八尾駅（大阪府八尾市）を初期表示位置にする
const DEFAULT_CENTER = [34.6174493, 135.5966055]
const DEFAULT_ZOOM = 14

const statusBar = document.querySelector('#status-bar')
const searchInput = document.querySelector('#search-input')
const searchBtn = document.querySelector('#search-btn')
const locateBtn = document.querySelector('#locate-btn')
const routeOriginInput = document.querySelector('#route-origin')
const routeDestinationInput = document.querySelector('#route-destination')
const routeOriginLocateBtn = document.querySelector('#route-origin-locate')
const routeSearchBtn = document.querySelector('#route-search-btn')
const routeResult = document.querySelector('#route-result')
const filterCheckboxes = {
  hellocycling: document.querySelector('#filter-hellocycling'),
  docomo: document.querySelector('#filter-docomo'),
}
const availableOnlyCheckbox = document.querySelector('#filter-available')

const map = L.map('map').setView(DEFAULT_CENTER, DEFAULT_ZOOM)
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  attribution: '&copy; OpenStreetMap contributors',
  maxZoom: 19,
}).addTo(map)

const clusterGroups = Object.fromEntries(
  SERVICES.map((service) => [
    service.id,
    L.markerClusterGroup({
      iconCreateFunction: (cluster) =>
        L.divIcon({
          html: `<div>${cluster.getChildCount()}</div>`,
          className: `marker-cluster marker-cluster-${service.className}`,
          iconSize: [40, 40],
        }),
    }),
  ])
)
for (const group of Object.values(clusterGroups)) group.addTo(map)

const routeLayer = L.layerGroup().addTo(map)

let allStations = []

function serviceLabel(id) {
  return SERVICES.find((s) => s.id === id)?.label ?? id
}

function stationIcon(station) {
  const service = SERVICES.find((s) => s.id === station.service)
  const dim = station.isRenting === false || station.bikesAvailable === 0
  return L.divIcon({
    className: '',
    html: `<div style="width:14px;height:14px;border-radius:50%;background:${service.color};opacity:${dim ? 0.35 : 1};border:2px solid #fff;box-shadow:0 0 2px rgba(0,0,0,.5)"></div>`,
    iconSize: [14, 14],
  })
}

function popupHtml(station) {
  const bikes = station.bikesAvailable ?? '?'
  const docks = station.docksAvailable ?? '?'
  const rentLink = station.rentUrl
    ? `<a class="rent-link" href="${station.rentUrl}" target="_blank" rel="noopener">アプリで予約 →</a>`
    : ''
  return `
    <div class="station-popup">
      <span class="service-tag ${station.service}">${serviceLabel(station.service)}</span>
      <h3>${station.name}</h3>
      ${station.address ? `<div>${station.address}</div>` : ''}
      <div class="stats">
        <div><div class="num">${bikes}</div>台数</div>
        <div><div class="num">${docks}</div>空き</div>
      </div>
      ${station.isRenting === false ? '<div>現在貸出停止中</div>' : ''}
      ${rentLink}
    </div>
  `
}

function passesFilters(station) {
  if (!filterCheckboxes[station.service]?.checked) return false
  if (availableOnlyCheckbox.checked) {
    if (station.isRenting === false) return false
    if (!station.bikesAvailable) return false
  }
  return true
}

function rebuildMarkers() {
  for (const group of Object.values(clusterGroups)) group.clearLayers()

  const grouped = { hellocycling: [], docomo: [] }
  for (const station of allStations) {
    if (!passesFilters(station)) continue
    const marker = L.marker([station.lat, station.lon], { icon: stationIcon(station) })
    marker.bindPopup(popupHtml(station))
    marker.stationRef = station
    grouped[station.service].push(marker)
  }
  for (const [serviceId, markers] of Object.entries(grouped)) {
    clusterGroups[serviceId].addLayers(markers)
  }

  statusBar.textContent = `表示中: ${grouped.hellocycling.length + grouped.docomo.length}件（HELLO CYCLING ${grouped.hellocycling.length} / ドコモ・バイクシェア ${grouped.docomo.length}）`
}

function normalize(text) {
  return text.toLowerCase().replace(/\s+/g, '')
}

// Place names (e.g. "渋谷駅") rarely match GBFS station names verbatim, and a
// loose substring match can land on an unrelated station with a similar name
// (e.g. "高座渋谷駅前" in Kanagawa). So a place/area lookup is tried first;
// station-name matching is only a fallback for exact/near-exact queries.
async function runSearch() {
  const query = searchInput.value.trim()
  if (!query) return

  statusBar.textContent = `「${query}」を検索中...`
  const place = await geocodePlace(query)
  if (place) {
    map.setView([place.lat, place.lon], 16)
    statusBar.textContent = `「${query}」周辺を表示中`
    return
  }

  const q = normalize(query)
  const matches = allStations.filter(
    (s) => normalize(s.name).includes(q) || normalize(s.address).includes(q)
  )

  if (matches.length > 0) {
    const bounds = L.latLngBounds(matches.map((s) => [s.lat, s.lon]))
    map.fitBounds(bounds, { maxZoom: 16, padding: [40, 40] })
    statusBar.textContent = `「${query}」に一致するステーション ${matches.length}件`
  } else {
    statusBar.textContent = `「${query}」に一致する結果が見つかりませんでした`
  }
}

searchBtn.addEventListener('click', runSearch)
searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') runSearch()
})

const GEOLOCATION_OPTIONS = { enableHighAccuracy: false, timeout: 15000, maximumAge: 60000 }

function geolocationErrorMessage(err) {
  switch (err.code) {
    case err.PERMISSION_DENIED:
      return '位置情報の利用が許可されていません。ブラウザのサイト設定（アドレスバー左のアイコン）で位置情報を「許可」にしてください'
    case err.POSITION_UNAVAILABLE:
      return '現在地を取得できませんでした（端末の位置情報サービスがオフになっている可能性があります）'
    case err.TIMEOUT:
      return '現在地の取得がタイムアウトしました。もう一度お試しください'
    default:
      return '現在地を取得できませんでした'
  }
}

locateBtn.addEventListener('click', () => {
  if (!navigator.geolocation) {
    statusBar.textContent = 'このブラウザは位置情報に対応していません'
    return
  }
  statusBar.textContent = '現在地を取得中...'
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      map.setView([pos.coords.latitude, pos.coords.longitude], 15)
      statusBar.textContent = '現在地周辺を表示中'
    },
    (err) => {
      statusBar.textContent = geolocationErrorMessage(err)
    },
    GEOLOCATION_OPTIONS
  )
})

const CURRENT_LOCATION_LABEL = '現在地'
let routeOriginCurrentLocation = null

routeOriginInput.addEventListener('input', () => {
  if (routeOriginInput.value !== CURRENT_LOCATION_LABEL) routeOriginCurrentLocation = null
})

routeOriginLocateBtn.addEventListener('click', () => {
  if (!navigator.geolocation) {
    showRouteError('このブラウザは位置情報に対応していません')
    return
  }
  routeOriginLocateBtn.disabled = true
  routeOriginLocateBtn.textContent = '取得中...'
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      routeOriginCurrentLocation = { lat: pos.coords.latitude, lon: pos.coords.longitude }
      routeOriginInput.value = CURRENT_LOCATION_LABEL
      routeOriginLocateBtn.disabled = false
      routeOriginLocateBtn.textContent = '現在地'
    },
    (err) => {
      routeOriginLocateBtn.disabled = false
      routeOriginLocateBtn.textContent = '現在地'
      showRouteError(geolocationErrorMessage(err))
    },
    GEOLOCATION_OPTIONS
  )
})

function showRouteError(message) {
  routeResult.classList.add('visible')
  routeResult.innerHTML = `<div class="route-error">${message}</div>`
}

function legIcon(label, color) {
  return L.divIcon({
    className: '',
    html: `<div style="width:22px;height:22px;border-radius:50%;background:${color};color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;border:2px solid #fff;box-shadow:0 0 3px rgba(0,0,0,.5)">${label}</div>`,
    iconSize: [22, 22],
  })
}

function formatLegDistance(meters) {
  return meters >= 1000 ? `${(meters / 1000).toFixed(1)}km` : `${Math.round(meters)}m`
}

function renderRoute(origin, destination, route) {
  routeLayer.clearLayers()

  L.marker([origin.lat, origin.lon], { icon: legIcon('S', '#1f8a55') })
    .bindPopup('出発地')
    .addTo(routeLayer)
  L.marker([destination.lat, destination.lon], { icon: legIcon('G', '#b3261e') })
    .bindPopup('目的地')
    .addTo(routeLayer)
  L.marker([route.originStation.lat, route.originStation.lon], {
    icon: legIcon('P', SERVICES.find((s) => s.id === route.originStation.service).color),
  })
    .bindPopup(popupHtml(route.originStation))
    .addTo(routeLayer)
  L.marker([route.destStation.lat, route.destStation.lon], {
    icon: legIcon('P', SERVICES.find((s) => s.id === route.destStation.service).color),
  })
    .bindPopup(popupHtml(route.destStation))
    .addTo(routeLayer)

  L.polyline(
    route.walk1.path ?? [
      [origin.lat, origin.lon],
      [route.originStation.lat, route.originStation.lon],
    ],
    { color: '#6b6375', weight: 3, dashArray: '4 6' }
  ).addTo(routeLayer)
  L.polyline(
    route.bike.path ?? [
      [route.originStation.lat, route.originStation.lon],
      [route.destStation.lat, route.destStation.lon],
    ],
    { color: '#1f8a55', weight: 4 }
  ).addTo(routeLayer)
  L.polyline(
    route.walk2.path ?? [
      [route.destStation.lat, route.destStation.lon],
      [destination.lat, destination.lon],
    ],
    { color: '#6b6375', weight: 3, dashArray: '4 6' }
  ).addTo(routeLayer)

  map.fitBounds(
    L.latLngBounds([
      [origin.lat, origin.lon],
      [destination.lat, destination.lon],
      [route.originStation.lat, route.originStation.lon],
      [route.destStation.lat, route.destStation.lon],
    ]),
    { padding: [40, 40] }
  )

  const estimatedTag = (leg) =>
    leg.estimated ? '<span title="道路ルートが取得できなかったため直線距離からの概算です">（概算）</span>' : ''

  routeResult.classList.add('visible')
  routeResult.innerHTML = `
    <div class="route-total">合計 約${Math.round(route.totalMinutes)}分</div>
    <div class="route-leg"><span class="leg-mode">🚶 徒歩</span><span class="leg-time">${Math.round(route.walk1.minutes)}分</span><span>出発地 → ${route.originStation.name}（${serviceLabel(route.originStation.service)} / ${formatLegDistance(route.walk1.distanceMeters)}）${estimatedTag(route.walk1)}</span></div>
    <div class="route-leg"><span class="leg-mode">🚲 自転車</span><span class="leg-time">${Math.round(route.bike.minutes)}分</span><span>${route.originStation.name} → ${route.destStation.name}（${formatLegDistance(route.bike.distanceMeters)}）${estimatedTag(route.bike)}</span></div>
    <div class="route-leg"><span class="leg-mode">🚶 徒歩</span><span class="leg-time">${Math.round(route.walk2.minutes)}分</span><span>${route.destStation.name} → 目的地（${serviceLabel(route.destStation.service)} / ${formatLegDistance(route.walk2.distanceMeters)}）${estimatedTag(route.walk2)}</span></div>
  `
}

async function runRouteSearch() {
  const originText = routeOriginInput.value.trim()
  const destText = routeDestinationInput.value.trim()
  if (!originText || !destText) {
    showRouteError('出発地と目的地を入力してください')
    return
  }
  if (!allStations.length) {
    showRouteError('ステーション情報を読み込み中です。しばらくお待ちください')
    return
  }

  routeResult.classList.add('visible')
  routeResult.innerHTML = '<div>経路を検索中...</div>'

  const originPoint =
    originText === CURRENT_LOCATION_LABEL && routeOriginCurrentLocation
      ? routeOriginCurrentLocation
      : await geocodePlace(originText)
  if (!originPoint) {
    showRouteError(`出発地「${originText}」が見つかりませんでした`)
    return
  }

  const destPoint = await geocodePlace(destText)
  if (!destPoint) {
    showRouteError(`目的地「${destText}」が見つかりませんでした`)
    return
  }

  const allowedServices = new Set(
    Object.entries(filterCheckboxes)
      .filter(([, checkbox]) => checkbox.checked)
      .map(([id]) => id)
  )
  if (allowedServices.size === 0) {
    showRouteError('少なくとも1つのサービスを選択してください')
    return
  }

  routeResult.innerHTML = '<div>道路ルートを計算中...</div>'
  const route = await buildRoute(originPoint, destPoint, allStations, allowedServices)
  if (!route) {
    showRouteError('近くに利用可能なステーションが見つかりませんでした')
    return
  }

  renderRoute(originPoint, destPoint, route)
}

routeSearchBtn.addEventListener('click', runRouteSearch)
for (const input of [routeOriginInput, routeDestinationInput]) {
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') runRouteSearch()
  })
}

for (const checkbox of [...Object.values(filterCheckboxes), availableOnlyCheckbox]) {
  checkbox.addEventListener('change', rebuildMarkers)
}

async function loadStations() {
  statusBar.textContent = 'ステーション情報を取得中...'
  try {
    allStations = await fetchAllStations((service, stations) => {
      statusBar.textContent = `${service.label} 読み込み完了（${stations.length}件）...`
    })
    rebuildMarkers()
  } catch (err) {
    console.error(err)
    statusBar.textContent = 'データの取得に失敗しました。時間をおいて再読み込みしてください。'
  }
}

// Station locations rarely change; only the bikes/docks counts do. Polling
// just station_status keeps the periodic refresh to a few hundred KB instead
// of re-downloading the multi-MB station_information feed every time.
async function pollStationStatus() {
  if (!allStations.length) return
  try {
    await refreshStationStatus(allStations)
    rebuildMarkers()
  } catch (err) {
    console.error(err)
  }
}

loadStations()
setInterval(pollStationStatus, REFRESH_INTERVAL_MS)
