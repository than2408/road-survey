export function bulkOwnerOf(unit) {
  const name = String(unit.name || '').trim();
  if (/^(?:ถนน)?(?:ทางหลวงชนบท|ทช\.?)/u.test(name)) return 'drr';
  if (/^(?:ถนน)?(?:ทางหลวง(?:แผ่นดิน)?(?:หมายเลข)?|ทล\.?)/u.test(name)) return 'doh';
  return 'other';
}

export function matchesBulkUnitFilter(unit, { owner = '', search = '' } = {}) {
  if (owner && bulkOwnerOf(unit) !== owner) return false;
  const raw = String(search).trim();
  if (!raw) return true;
  const routeOf = name => name.match(/^(?:ถนน)?(?:ทางหลวง(?:แผ่นดิน)?(?:หมายเลข)?|ทล\.?)\s*0*(\d{1,4})(?!\d)/u)?.[1];
  const routeInput = raw.match(/^(?:ทล\.?\s*|ทางหลวง(?:แผ่นดิน)?(?:หมายเลข)?\s*)(\d+)$/u);
  if (routeInput) return bulkOwnerOf(unit) === 'doh' && routeOf(String(unit.name || '')) === String(Number(routeInput[1]));
  if (/^\d+$/u.test(raw) && owner === 'doh') return routeOf(String(unit.name || '')) === String(Number(raw));
  const key = raw.toLowerCase().replace(/\s+/g, '');
  return `${unit.code || ''} ${unit.name || ''} ${unit.id || ''}`.toLowerCase().replace(/\s+/g, '').includes(key);
}
