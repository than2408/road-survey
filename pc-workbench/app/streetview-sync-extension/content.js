(() => {
  let lastKey = '';

  function parseStreetViewUrl(href) {
    let match = /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),[\d.]+a(?:,[^/]*?([\d.]+)h)?/i.exec(href || '');
    if (match) {
      const lat = Number(match[1]);
      const lng = Number(match[2]);
      const heading = match[3] != null ? Number(match[3]) : null;
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        return { lat, lng, heading: Number.isFinite(heading) ? heading : null };
      }
    }
    match = /(?:viewpoint|cbll)=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/i.exec(href || '');
    if (match) {
      const lat = Number(match[1]);
      const lng = Number(match[2]);
      if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng, heading: null };
    }
    return null;
  }

  function tick() {
    const pos = parseStreetViewUrl(location.href);
    if (!pos) return;
    const key = `${pos.lat.toFixed(6)},${pos.lng.toFixed(6)},${pos.heading != null ? Math.round(pos.heading) : ''}`;
    if (key === lastKey) return;
    lastKey = key;
    try {
      chrome.runtime.sendMessage({ type: 'sv_pos', ...pos });
    } catch {}
  }

  setInterval(tick, 350);
  window.addEventListener('popstate', tick);
  window.addEventListener('hashchange', tick);
  tick();
})();
