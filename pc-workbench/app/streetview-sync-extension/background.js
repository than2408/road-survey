let lastSentKey = '';

function parseStreetViewUrl(href) {
  if (!href) return null;
  try {
    const host = new URL(href).hostname;
    if (!/(^|\.)google\.(com|co\.th)$/i.test(host)) return null;
  } catch {
    return null;
  }
  // Standard Street View URL: /@15.2358239,104.8681054,122a,75y,77.15h,89.84t/... (or 3a)
  let match = /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),[\d.]+a(?:,[^/]*?([\d.]+)h)?/i.exec(href);
  if (match) {
    const lat = Number(match[1]);
    const lng = Number(match[2]);
    const heading = match[3] != null ? Number(match[3]) : null;
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      return { lat, lng, heading: Number.isFinite(heading) ? heading : null };
    }
  }
  // Fallback: viewpoint=lat,lng or cbll=lat,lng
  match = /(?:viewpoint|cbll)=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/i.exec(href);
  if (match) {
    const lat = Number(match[1]);
    const lng = Number(match[2]);
    if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng, heading: null };
  }
  return null;
}

function sendPos(pos) {
  if (!pos || !Number.isFinite(pos.lat) || !Number.isFinite(pos.lng)) return;
  const key = `${pos.lat.toFixed(6)},${pos.lng.toFixed(6)},${pos.heading != null ? Math.round(pos.heading) : ''}`;
  if (key === lastSentKey) return;
  lastSentKey = key;
  fetch('http://127.0.0.1:8090/api/streetview-pos', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      lat: pos.lat,
      lng: pos.lng,
      heading: pos.heading ?? null
    })
  }).catch(() => {});
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === 'sv_pos') sendPos(msg);
});

chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  const url = changeInfo.url || tab?.url || '';
  const pos = parseStreetViewUrl(url);
  if (pos) sendPos(pos);
});
