export function monthStartIsoUTC(nowIso: string) {
  const d = new Date(nowIso);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth(); // 0-based
  return new Date(Date.UTC(y, m, 1, 0, 0, 0, 0)).toISOString();
}

export function nextMonthStartIsoUTC(nowIso: string) {
  const d = new Date(nowIso);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  return new Date(Date.UTC(y, m + 1, 1, 0, 0, 0, 0)).toISOString();
}


