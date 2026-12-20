import { convertIndicative } from "./fx.js";
const DAY = 86_400_000;
export const MAX_SALE_CHART_GAP = 30 * DAY;

function median(prices) {
  prices.sort((a, b) => a - b);
  const middle = Math.floor(prices.length / 2);
  return prices.length % 2 ? prices[middle] : (prices[middle - 1] + prices[middle]) / 2;
}

// Editorial references can be month-only and include buyer premiums.
// Keep them off the live comp series and never invent a missing sale day.
export function auctionHistoryDays(results, now = Date.now()) {
  const days = new Map();
  const seen = new Set();
  for (const {date, amount, venue} of results) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
        Date.parse(date) > now || new Date(date).toISOString().slice(0,10) !== date ||
        !Number.isFinite(amount) || amount <= 0 || !venue) continue;
    const key = JSON.stringify([date, amount, venue]);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!days.has(date)) days.set(date,{prices:[],venues:new Set()});
    days.get(date).prices.push(amount);
    days.get(date).venues.add(venue);
  }
  return [...days.keys()].sort().map(recordedAt => {
    const { prices, venues } = days.get(recordedAt);
    return { recordedAt, amount:median(prices), count:prices.length, venue:[...venues].join(" + "), basis:"daily" };
  });
}

// Wide slab charts summarize the actual matched transactions in UTC calendar weeks.
// Retained daily summaries without their original sales cannot supply a weekly median.
function saleTrendPoints(days) {
  if (days.length < 12 || days.at(-1).x - days[0].x < 42 * DAY ||
      !days.every(p => p.granularity === "daily_median" && p.saleCount > 0 &&
        p.observations?.length === p.saleCount && p.observations.every(s =>
          s.currency === p.currency && amount(s.amount) !== null))) return null;
  const weeks = new Map();
  for (const day of days) {
    const monday = Math.floor((day.x + 3 * DAY) / (7 * DAY)) * 7 * DAY - 3 * DAY;
    if (!weeks.has(monday)) weeks.set(monday, { start: day.x, prices: [] });
    const week = weeks.get(monday);
    week.end = day.x;
    for (const sale of day.observations) week.prices.push(Number(sale.amount));
  }
  // A week with two sales has no resistance to an extreme reported amount.
  // On consistently thin markets take a trailing fortnight of transactions
  // at the last sale in each calendar week. Never invent an observation for a quiet day,
  // borrow a future price or pull a sale from outside the selected range.
  if (weeks.size >= 8 && median(Array.from(weeks.values(), week => week.prices.length)) < 3) {
    let first = 0;
    let last = 0;
    return Array.from(weeks.values(), ({start, end}) => {
      while (end - days[first].x >= 14 * DAY) first++;
      while (days[last].x < end) last++;
      const prices = days.slice(first, last + 1).flatMap(p => p.observations.map(s => Number(s.amount)));
      return { x: end, start, windowStart: days[first].x,
        recordedAt: new Date(end).toISOString(), currency: days[0].currency, amount: median(prices),
        saleCount: prices.length, granularity: "rolling_median" };
    });
  }
  return [...weeks].map(([monday, { start, end, prices }]) => ({
    x: end, start, weekOf: new Date(monday).toISOString().slice(0, 10), recordedAt: new Date(end).toISOString(), currency: days[0].currency,
    amount: median(prices), saleCount: prices.length, granularity: "weekly_median",
  }));
}

// An archived daily median is a single observation, not a list of its
// contributing prices. Use a labelled moving average for dense mixed charts,
// with no weight for missing days. Keep every exact date in the same order.
export function saleDayView(model, showDaily = false) {
  const {points} = model;
  if (points.length < 18 || points.at(-1).x - points[0].x < 42 * DAY ||
      !points.some(p => ["pokeinvest","pkmnprices","compsapi"].includes(p.summarySource)) ||
      !points.every(p => p.granularity === "daily_median")) return model;
  let first = 0, sum = 0, dense = 0;
  const average = points.map((point, i) => {
    const day = Math.floor(point.x / DAY);
    while (day - Math.floor(points[first].x / DAY) >= 7) sum -= points[first++].amount;
    // Keep study observations literal, including runs of auctions a few
    // days apart. Never average across the boundary to ordinary sale days.
    if (point.summarySource === "study" || points[i-1]?.summarySource === "study") first = i;
    if (first === i) sum = 0;
    sum += point.amount;
    const count = i - first + 1;
    if (count >= 3) dense++;
    return {x:point.x, start:point.x, daily:point.amount, count, amount:sum / count,
      ...(point.summarySource === "study" ? {summarySource:"study", saleCount:point.saleCount} : {})};
  });
  if (dense < points.length / 2) return model;
  if (showDaily) return {...model, canShowDaily:true};
  const change = average.at(-1).amount - average[0].amount;
  return {...model, canShowDaily:true, dailyAverage:average, summary:{
    ...model.summary, change, changePercent:average[0].amount > 0 ? change / average[0].amount * 100 : null,
  }};
}

// One dated representative per currency, while retaining every validated sale.
export function completedSalePriceHistory(result, previous = null) {
  const ids = new Set(
    result.eligibleEvidenceIds || result.contributingEvidenceIds,
  );
  const sales = result.evidence.filter((sale) => ids.has(sale.transactionKey));
  const sourceKey = JSON.stringify(
    sales
      .map((sale) => [
        sale.transactionKey,
        sale.soldAt,
        sale.amount,
        sale.currency,
      ])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  );
  if (
    previous?.version === "daily-median-v1" &&
    previous.sourceKey === sourceKey &&
    Array.isArray(previous.points)
  )
    return previous;
  const days = new Map();
  for (const sale of sales) {
    const recordedAt = `${new Date(sale.soldAt).toISOString().slice(0, 10)}T00:00:00Z`;
    const key = `${sale.currency}|${recordedAt}`;
    if (!days.has(key)) days.set(key, []);
    days.get(key).push({
      recordedAt: sale.soldAt,
      amount: sale.amount,
      currency: sale.currency,
      providerVariantId: sale.transactionKey,
    });
  }
  const points = [...days.values()]
    .map((observations) => {
      observations.sort(
        (a, b) =>
          a.recordedAt.localeCompare(b.recordedAt) ||
          b.providerVariantId.localeCompare(a.providerVariantId),
      );
      const values = observations.map(point => point.amount);
      const dayMedian = median(values);
      return {
        recordedAt: `${new Date(observations[0].recordedAt).toISOString().slice(0, 10)}T00:00:00Z`,
        amount: dayMedian,
        currency: observations[0].currency,
        low: values[0],
        high: values.at(-1),
        saleCount: observations.length,
        provider: "eBay daily median",
        granularity: "daily_median",
        saleIds: observations.map((point) => point.providerVariantId),
      };
    })
    .sort(
      (a, b) =>
        a.recordedAt.localeCompare(b.recordedAt) ||
        a.currency.localeCompare(b.currency),
    );
  return { version: "daily-median-v1", sourceKey, points };
}

// Re-express recorded prices at one dated reference rate; never invent historical FX.
export function displayHistoryCurrency(model, currency, rate, now = Date.now()) {
  const factor = convertIndicative(1, model.currency, currency, rate, now);
  // Keep recorded native amounts visible when optional display conversion fails.
  if (factor === null) return { ...model, nativeCurrency: model.currency, rateRef: null, conversionUnavailable: true, points: model.points.map(point => ({ ...point, nativeAmount: point.amount, nativeCurrency: model.currency })), observations: (model.observations || []).map(point => ({ ...point, nativeAmount: point.amount, nativeCurrency: model.currency })) };
  const convert = value => value === null || value === undefined || factor === null ? null : value * factor;
  return {
    ...model,
    currency,
    weeklyPoints: model.weeklyPoints?.map(point => ({ ...point, currency, amount: convert(point.amount) })) || null,
    rollingPoints: model.rollingPoints?.map(point => ({ ...point, currency, amount: convert(point.amount) })) || null,
    nativeCurrency: model.currency,
    rateRef: model.currency !== currency && factor !== null ? rate.rateRef : null,
    conversionUnavailable: factor === null,
    points: factor === null ? [] : model.points.map(point => ({ ...point, nativeAmount: point.amount, nativeCurrency: model.currency, amount: convert(point.amount), low: convert(point.low), high: convert(point.high) })),
    observations: (model.observations || []).map(point => ({ ...point, nativeAmount: point.amount, nativeCurrency: model.currency, amount: convert(point.amount) })),
    purchases: factor === null ? [] : model.purchases.map(point => ({ ...point, y: convert(point.y) })),
    basis: convert(model.basis),
    summary: { ...model.summary, average: convert(model.summary.average), low: convert(model.summary.low), high: convert(model.summary.high), change: convert(model.summary.change), days: factor === null ? 0 : model.summary.days, changePercent: factor === null ? null : model.summary.changePercent },
  };
}
const ranges = { "1d": 1, "1w": 7, "1m": 31, "3m": 93, "6m": 186, "1y": 366 };

// Long ranges use calendar anniversaries. Clamp February 29 to the last
// day of February in non-leap years, and include the full starting UTC day.
export function historyCutoff(range, now = Date.now()) {
  if (range === "5y" || range === "3y") {
    const day = new Date(now);
    const month = day.getUTCMonth();
    day.setUTCHours(0, 0, 0, 0);
    day.setUTCFullYear(day.getUTCFullYear() - Number(range[0]));
    if (day.getUTCMonth() !== month) day.setUTCDate(0);
    return day.getTime();
  }
  return Object.hasOwn(ranges, range) ? now - ranges[range] * DAY : -Infinity;
}

// Offer one extra multi-year choice only when distinct from All time.
export function historyPeriods(points, now = Date.now()) {
  const periods = [["1m", "1M"], ["6m", "6M"], ["1y", "1Y"]];
  const earliest = points.reduce((first, point) => {
    const time = timestamp(point.recordedAt);
    return Number.isFinite(time) ? Math.min(time, first) : first;
  }, now);
  if (earliest < historyCutoff("5y", now)) periods.push(["5y", "5Y"]);
  else if (earliest < historyCutoff("3y", now)) periods.push(["3y", "3Y"]);
  return [...periods, ["all", "All"]];
}

function timestamp(value) {
  if (typeof value !== "string") return NaN;
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T.*)?$/.exec(value);
  if (!match) return NaN;
  const date = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
  );
  if (date.toISOString().slice(0, 10) !== value.slice(0, 10)) return NaN;
  return Date.parse(value);
}

function amount(value) {
  if (
    value === null ||
    value === undefined ||
    value === "" ||
    typeof value === "boolean"
  )
    return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

// Receives an already matched provider series; never fills missing dates/prices.
export function cardPriceHistoryWindow(
  item,
  history,
  range = "all",
  now = Date.now(),
) {
  const cutoff = historyCutoff(range, now);
  const selectedRange = cutoff === -Infinity ? "all" : range;
  const currency = item.currency || "USD";
  const points = history
    .flatMap((point) => {
      const x = timestamp(point.recordedAt);
      const y = amount(point.amount);
      if (
        !Number.isFinite(x) ||
        x < (point.granularity === "daily_median" ? Math.floor(cutoff / DAY) * DAY : cutoff) ||
        x > now ||
        y === null ||
        point.currency !== currency
      )
        return [];
      return [{ ...point, x, amount: y }];
    })
    .sort((left, right) => left.x - right.x);
  const purchases = (item.transactions || [])
    .flatMap((transaction) => {
      const x = timestamp(transaction.date);
      const total = amount(transaction.totalCost);
      const quantity = Number(transaction.quantity);
      if (
        transaction.type !== "purchase" ||
        transaction.currency !== currency ||
        transaction.costBasisKnown === false ||
        transaction.acquisitionCostKnown === false ||
        transaction.acquisitionDateKnown === false ||
        !Number.isFinite(x) ||
        x < cutoff ||
        x > now ||
        total === null ||
        !Number.isFinite(quantity) ||
        quantity <= 0
      )
        return [];
      return [{ x, y: total / quantity, transaction }];
    })
    .sort((left, right) => left.x - right.x);
  const values = points.map((point) => point.amount);
  const observations = points.flatMap(point => point.observations || []).map(point => ({ ...point, x: timestamp(point.recordedAt) })).filter(point => Number.isFinite(point.x) && point.x <= now && point.currency === currency);
  const bounds = points
    .flatMap((point) => [point.amount, amount(point.low), amount(point.high)])
    .filter((value) => value !== null);
  const first = points[0];
  const last = points.at(-1);
  const trend = saleTrendPoints(points);
  const plot = trend ?? points;
  const intervals = [];
  if (first?.granularity === "daily_median") {
    for (let i = 1; i < plot.length; i++) {
      // Measure silence between real transactions, not between Monday labels.
      const from = plot[i - 1].x, until = plot[i].start ?? plot[i].x;
      if (until - from > MAX_SALE_CHART_GAP)
        intervals.push({ from, until, days: Math.round((until - from) / DAY), rightIndex: i });
    }
  }
  const changeFrom = plot[0];
  const changeTo = plot.at(-1);
  const paid = amount(item.costBasis);
  const quantity = Number(item.quantity);
  const knownLots = (item.lots || [])
    .filter((lot) => Number(lot.quantityRemaining) > 0)
    .every(
      (lot) =>
        lot.costBasisKnown !== false &&
        (!lot.currency || lot.currency === currency),
    );
  const basis =
    paid !== null && quantity > 0 && Number.isFinite(quantity) && knownLots
      ? paid / quantity
      : null;
  // Ownership dates belong to the portfolio, not the card's market-history axis.
  const earliest = first?.x ?? now;
  const end = selectedRange === "all" ? (last?.x ?? now) : now;
  const start =
    selectedRange === "all"
      ? Math.min(earliest, end - (earliest === end ? DAY : 0))
      : first
        ? Math.min(earliest, end - DAY)
        : cutoff;
  return {
    range: selectedRange,
    currency,
    points,
    weeklyPoints: trend?.[0].granularity === "weekly_median" ? trend : null,
    rollingPoints: trend?.[0].granularity === "rolling_median" ? trend : null,
    intervals,
    observations,
    purchases,
    basis,
    start,
    end,
    summary: {
      average: values.length
        ? values.reduce((sum, value) => sum + value, 0) / values.length
        : null,
      low: bounds.length ? Math.min(...bounds) : null,
      high: bounds.length ? Math.max(...bounds) : null,
      days: new Set(
        points.map((point) => new Date(point.x).toISOString().slice(0, 10)),
      ).size,
      change: points.length >= 2 ? changeTo.amount - changeFrom.amount : null,
      changePercent:
        points.length >= 2 && changeFrom.amount > 0
          ? ((changeTo.amount - changeFrom.amount) / changeFrom.amount) * 100
          : null,
    },
  };
}

// Reduce dense previews to a single representative bend per horizontal slice.
// The detail view and dated prices keep all of the original observations.
function simplifyPreview(points, limit) {
  if (points.length <= limit) return points;
  const selected = [points[0]];
  const width = (points.length - 2) / (limit - 2);
  for (let slice = 0; slice < limit - 2; slice++) {
    const start = 1 + Math.floor(slice * width);
    const end = 1 + Math.floor((slice + 1) * width);
    const before = selected.at(-1), after = points[end];
    let best = points[start], largest = -1;
    for (let i = start; i < end; i++) {
      const point = points[i];
      const area = Math.abs((after.time - before.time) * (point.value - before.value) -
        (point.time - before.time) * (after.value - before.value));
      if (area > largest) { best = point; largest = area; }
    }
    selected.push(best);
  }
  return [...selected, points.at(-1)];
}

// One continuous segment at a time. Limit each tangent to the shallower
// adjacent slope so a curved preview can't invent new highs or lows.
export function priceTrendPath(line) {
  if (typeof line !== "string" || !line) return null;
  const points = line.split(" ").map(pair => pair.split(",").map(Number));
  if (points.some(([x, y], i) => points[i].length !== 2 || !Number.isFinite(x + y) ||
      x < 0 || x > 100 || y < 0 || y > 40 || (i && x < points[i - 1][0]))) return null;
  const [[firstX, firstY]] = points;
  if (points.length === 1) return { x: firstX, y: firstY };
  const slopes = points.slice(1).map(([x, y], i) => x === points[i][0] ? 0 :
    (y - points[i][1]) / (x - points[i][0]));
  const tangent = i => {
    const left = slopes[i - 1] ?? slopes[i], right = slopes[i] ?? left;
    return left * right > 0 ? Math.sign(left) * Math.min(Math.abs(left), Math.abs(right)) : 0;
  };
  const round = value => Number(value.toFixed(3));
  let stroke = `M${firstX},${firstY}`;
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1], [x, y] = points[i];
    const dx = (x - x0) / 3;
    stroke += points.length === 2 || !dx ? `L${x},${y}` :
      `C${round(x0 + dx)},${round(y0 + dx * tangent(i - 1))} ${round(x - dx)},${round(y - dx * tangent(i))} ${x},${y}`;
  }
  return { stroke, area: `${stroke}L${points.at(-1)[0]},40L${firstX},40Z` };
}

// Input is one already-matched printing/condition/grade series, never purchase costs.
export function priceTrendPreview(history, currency = "USD", now = Date.now(), { allTime = false } = {}) {
  const days = new Map();
  for (const point of history) {
    const time = timestamp(point.recordedAt), value = amount(point.amount);
    if (!Number.isFinite(time) || time > now || value === null || point.currency !== currency) continue;
    const day = Math.floor(time / DAY) * DAY;
    if (!days.has(day)) days.set(day, []);
    days.get(day).push({ ...point, x: day, amount: value });
  }
  const sorted = [...days].sort((a, b) => a[0] - b[0]);
  const recent = allTime ? sorted : sorted.filter(([day]) => day >= Math.floor(now / DAY) * DAY - 92 * DAY);
  const savedRange = recent.length < 2;
  const records = savedRange ? sorted : recent;
  if (records.length < 2) return null;
  const daily = records.map(([x, rows]) => rows.length === 1 ? rows[0] :
    { x, amount: median(rows.map(point => point.amount)) });
  const trend = saleTrendPoints(daily);
  const sales = daily.every(point => point.granularity === "daily_median");
  const points = (trend ?? daily).map(point => ({ time: point.x, start: point.start ?? point.x, value: point.amount }));
  const first = points[0], last = points.at(-1);
  const values = points.map(point => point.value);
  const low = Math.min(...values), high = Math.max(...values);
  const center = low + (high - low) / 2;
  const span = Math.max(high - low, center * 0.04, 0.01);
  const segments = [];
  for (const point of points) {
    const segment = segments.at(-1);
    if (!segment || (sales && point.start - segment.at(-1).time > MAX_SALE_CHART_GAP)) segments.push([point]);
    else segment.push(point);
  }
  // A full-width guide can show more detail than a collection sparkline.
  const lines = segments.map(segment => simplifyPreview(segment, allTime ? 96 : 16).map(point =>
    `${((point.time - first.time) / (last.time - first.time) * 100).toFixed(2)},${(20 - (point.value - center) / span * 32).toFixed(2)}`).join(" "));
  const change = last.value - first.value;
  return { line: lines.join(" "), segments: lines.length > 1 ? lines : undefined, savedRange,
    weekly: trend?.[0].granularity === "weekly_median", rolling: trend?.[0].granularity === "rolling_median",
    change, percent: first.value > 0 ? change / first.value * 100 : null, direction: change > 0 ? "up" : change < 0 ? "down" : "flat",
    firstDate: new Date(first.start).toISOString().slice(0, 10), lastDate: new Date(last.time).toISOString().slice(0, 10), days: daily.length };
}

// Input is validated, distinct UTC days from matchedGuideTracks. Preserve every
// date for scrubbing, including isolated days. Never smooth across a change in
// measurement (historical average vs. market quote) or a long reporting gap.
// Give empty stretches a visible break instead of letting a few isolated
// records consume most of the plot. Inside each run keep calendar spacing.
// Only display coordinates change. Lookups and readouts use the original days.
export function historyTimeScale(days, gapLimit = MAX_SALE_CHART_GAP, gaps = null) {
  const last = days.length - 1;
  if (last < 0) return {x:[],breaks:[],compressed:false};
  const offsets = [0], breaks = [];
  let occupied = 0;
  for (let i = 1; i <= last; i++) {
    const gap = days[i] - days[i - 1];
    if (gaps ? gaps.has(i) : gap > gapLimit) breaks.push(i);
    else occupied += gap;
  }
  // On sparse, multi-year sales charts a single active month can otherwise
  // push a decade of auctions into just a few pixels. Give those gaps at
  // least one month of display space, with diminishing space for longer gaps.
  // Dense histories still devote most of the width to observed runs.
  const sparse = gaps && gapLimit > 0 && days[last] - days[0] >= 730 * DAY &&
    breaks.length >= 2 && 3 * breaks.length >= last;
  const limit = occupied > 0 ? Math.max(DAY, occupied * Math.min(.06, 1 / (3 * breaks.length))) : Infinity;
  for (let i = 1; i <= last; i++) {
    const gap = days[i] - days[i - 1];
    const interrupted = gaps ? gaps.has(i) : gap > gapLimit;
    const width = sparse && interrupted && gap > gapLimit
      ? gapLimit * (1 + .6 * Math.log(gap / gapLimit))
      : interrupted ? Math.min(gap, limit) : gap;
    offsets.push(offsets[i - 1] + width);
  }
  const span = offsets[last];
  const x = days.map((_,i) => span ? 100 * (offsets[i] / span) : 50);
  return { x, breaks, compressed: span < days[last] - days[0] };
}

// Keep a predictable, legible right axis. The full value remains in the
// readout. A flat market gets a stable, centered reference rather than spikes.
export function historyPriceAxis(low, high, currency) {
  const middle = (high + low) / 2;
  const radius = Math.max((high - low) * .61, high * .012, .02);
  const min = Math.max(0, middle - radius), max = middle + radius;
  const target = (max - min) / 4.6;
  const magnitude = 10 ** Math.floor(Math.log10(target));
  const unit = [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(n => n * magnitude >= target) ?? 10;
  const step = Math.max(.01, Math.round(100 * unit * magnitude) / 100);
  const first = Math.ceil((min - step * 1e-8) / step);
  const last = Math.floor((max + step * 1e-8) / step);
  const ticks = Array.from({length:last - first + 1}, (_,i) => Math.round((first + i) * step * 100) / 100);
  const compact = step >= 100 && high >= 10000;
  const format = new Intl.NumberFormat("en-US", { style:"currency", currency,
    notation:compact ? "compact" : "standard", minimumFractionDigits:step < 1 ? 2 : 0,
    maximumFractionDigits:compact ? 3 : 2 });
  const labels = ticks.map(value => format.format(value));
  if (new Set(labels).size !== labels.length) {
    const exact = new Intl.NumberFormat("en-US", {style:"currency", currency, minimumFractionDigits:0, maximumFractionDigits:2});
    ticks.forEach((v,i) => { labels[i] = exact.format(v); });
  }
  return { min, max, ticks, labels };
}

// Dates always refer to an actual observation, even next to a time break.
export function historyTimeLabels(days, x) {
  if (!days.length) return [];
  const last = days.length - 1;
  const span = days[last] - days[0];
  const month = span > 180 * DAY;
  const year = month || new Date(days[0]).getUTCFullYear() !== new Date(days[last]).getUTCFullYear();
  const format = new Intl.DateTimeFormat("en-US", {month:"short", timeZone:"UTC",
    ...(!month && {day:"numeric"}), ...(year && {year:"numeric"})});
  const label = i => format.format(days[i]);
  const indices = last ? [0,last] : [0];
  const used = new Set(indices.map(label));
  const inside = [];
  for (const anchor of [50,25,75]) {
    const i = closestGuideDay(x,anchor);
    const text = label(i);
    if (used.has(text) || Math.abs(x[i]-anchor) > 9 || [...indices,...inside].some(j=>Math.abs(x[j]-x[i])<18)) continue;
    used.add(text);
    inside.push(i);
  }
  return [...indices,...inside].sort((a,b)=>a-b).map(i => ({
    i, x:x[i], text:label(i), extra:i !== 0 && i !== last && Math.abs(x[i]-50) > 9,
  }));
}

export function guideChart(points, trend = false, domain = null, currency = null) {
  // Change-only market series have a slower reporting cadence than daily
  // quotes. A gap is a separate straight connector between two observed
  // values. Never interpolate a selectable price or cross a change of source.
  if (!points.length) return null;
  const monthly = points[0].monthly === true;
  const gapLimit = monthly ? 31 * DAY : trend ? 90 * DAY : MAX_SALE_CHART_GAP;
  let low = Infinity, high = -Infinity;
  const days = points.map(point => {
    low = Math.min(low, point.amount);
    high = Math.max(high, point.amount);
    return Date.parse(point.recordedAt);
  });
  // Compare different native currencies on a shared calendar, without
  // stretching a shorter series or extrapolating missing observations.
  const start = Math.min(days[0], domain?.start ?? days[0]);
  const end = Math.max(days.at(-1), domain?.end ?? days.at(-1));
  const span = end - start;
  const height = Math.max(high - low, high * .02, .01);
  const axis = currency ? historyPriceAxis(low,high,currency) : null;
  const time = currency ? historyTimeScale(days,gapLimit) : null;
  // The monthly archive spans at most 26 months. Preserve calendar spacing
  // and mark missing months instead of squeezing a year into a tiny seam.
  if (monthly && time && span) {
    time.x = days.map(day => 100 * (day - start) / span);
    time.compressed = false;
  }
  const runs = [], gaps = [];
  const round = n => Number(n.toFixed(3));
  let largestGap = 0;
  const positions = points.map(({ amount, archive, snapshot }, index) => {
    const gap = index ? days[index] - days[index-1] : 0;
    largestGap = Math.max(largestGap, gap);
    const sameSeries = index > 0 && !!archive === !!points[index-1].archive &&
      !!snapshot === !!points[index-1].snapshot;
    if (sameSeries && gap > gapLimit) gaps.push(index);
    if (!sameSeries || gap > gapLimit) runs.push({ archive:!!archive, coordinates:[] });
    const x = time ? round(time.x[index]) : span ? round(100 * (days[index]-start) / span) : 50;
    const y = axis ? round(40 * (axis.max - amount) / (axis.max - axis.min))
      : round(20 - 34 * (amount - (high + low) / 2) / height);
    runs.at(-1).coordinates.push(x + "," + y);
    return { x, y };
  });
  const paths = runs.map(({ archive, coordinates }) => ({ archive, ...priceTrendPath(coordinates.join(" ")) }));
  const bridges = gaps.map(i => {
    const a = positions[i-1], b = positions[i];
    return "M" + a.x + "," + a.y + "L" + b.x + "," + b.y;
  }).join("");
  return { positions, paths, bridges, low, high, axis, time, gapDays:largestGap > gapLimit ? largestGap / DAY - 1 : 0 };
}

export function closestGuideDay(positions, x) {
  let lo = 0, hi = positions.length - 1;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if ((positions[mid].x ?? positions[mid]) < x) lo = mid + 1;
    else hi = mid;
  }
  return lo && x - (positions[lo-1].x ?? positions[lo-1]) < (positions[lo].x ?? positions[lo]) - x ? lo - 1 : lo;
}
