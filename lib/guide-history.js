// The release contains only Cardmarket single-product trend prices in euro
// cents. A missing day is never a zero price or a carry-forward observation.
const MAX_BYTES = 8 * 1024 * 1024;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function readGuideHistory(guide) {
  const encoded = guide?.trendHistory;
  if (typeof encoded !== "string" || !encoded || encoded.length > 2_000_000 ||
      guide.currency !== "EUR" || typeof DecompressionStream !== "function") return null;
  try {
    const bytes = Uint8Array.from(atob(encoded), ch => ch.charCodeAt(0));
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
    const parts = [];
    let length = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BYTES) {
        await reader.cancel();
        return null;
      }
      parts.push(value);
    }
    const [days, series] = JSON.parse(await new Blob(parts).text());
    const asOf = Date.parse(guide.asOf);
    if (!Number.isFinite(asOf) || !Array.isArray(days) || !days.length || days.length > 3660 ||
        !series || typeof series !== "object" || Array.isArray(series) ||
        days.some((day, i) => !DATE.test(day) || (i && day <= days[i-1]) ||
          new Date(day).toISOString().slice(0, 10) !== day || Date.parse(day) > asOf)) return null;
    return { days, series };
  } catch {
    return null; // A damaged archive or an older WebView must not hide the current guide.
  }
}

export function guideTrend(history, id, foil, current) {
  if (!history || !/^[1-9]\d{0,9}$/.test(id) || !Object.hasOwn(history.series, id)) return [];
  const track = history.series[id]?.[foil ? 1 : 0];
  if (!Array.isArray(track) || !track.length || track.length !== history.days.length ||
      track.some(n => n !== null && (!Number.isSafeInteger(n) || n <= 0 || n > 1e10))) return [];
  const values = new Map();
  track.forEach((value, i) => {
    if (value !== null) values.set(history.days[i], value / 100);
  });
  const asOf = Date.parse(current?.asOf);
  if (Number.isFinite(asOf) && asOf <= Date.now() + 300_000) {
    const date = new Date(asOf).toISOString().slice(0, 10);
    const amount = current.prices?.[foil ? "trend-holo" : "trend"];
    if (Number.isFinite(amount) && amount > 0) values.set(date, amount);
    else values.delete(date);
  }
  return Array.from(values, ([recordedAt, amount]) => ({ recordedAt, amount, currency: "EUR" }));
}
