import test from "node:test";
import assert from "node:assert/strict";
import { historyPriceAxis, historyTimeLabels, historyTimeScale, auctionHistoryDays, saleDayView, cardPriceHistoryWindow, displayHistoryCurrency, completedSalePriceHistory, priceTrendPreview, priceTrendPath, guideChart, closestGuideDay, historyPeriods, historyCutoff } from "../lib/price-history.js";

test("auction days use dated lots, exclude uncertain dates and roll one median per day", () => {
  const lot = {venue:"North",date:"2021-01-14",amount:300000};
  const rows = [lot,{...lot,amount:500000,venue:"West"},{...lot,date:"2021-03"},{...lot,date:"2022-02-29"},
    {...lot,date:"2021-04-02"},{...lot,date:"2021-02-01",amount:0},{...lot,amount:NaN},
    {...lot,date:"2030-09-10"},{...lot}];
  assert.deepEqual(auctionHistoryDays(rows,Date.parse("2025-12-01")),[
    {recordedAt:"2021-01-14",amount:400000,count:2,venue:"North + West",basis:"daily"},
    {recordedAt:"2021-04-02",amount:300000,count:1,venue:"North",basis:"daily"},
  ]);
});

test("preview curves hit every retained date without creating new extremes or joining separate runs", () => {
  const points = [[0, 29], [1.12, 10], [23, 5], [30, 15], [35, 15], [97, 36], [100, 4]];
  const { stroke, area } = priceTrendPath(points.join(" "));
  assert.equal(area, stroke + "L100,40L0,40Z");
  const [start, ...curves] = stroke.split("C");
  assert.equal(start, "M0,29");
  assert.equal(curves.length, points.length - 1);
  for (const [index, curve] of curves.entries()) {
    const [x0, y0] = points[index], [x1, y1] = points[index + 1];
    const [ax, ay, bx, by, x, y] = curve.split(/[ ,]/).map(Number);
    assert.deepEqual([x, y], [x1, y1]);
    assert.ok(x0 <= ax && ax <= bx && bx <= x);
    assert.ok(y0 <= y ? y0 <= ay && ay <= by && by <= y : y0 >= ay && ay >= by && by >= y);
  }
  assert.deepEqual(priceTrendPath("9,4"), { x: 9, y: 4 });
  assert.equal(priceTrendPath("12,4 55,9").stroke, "M12,4L55,9");
  for (const bad of ["0,1 2,NaN", "20,1 5,1", "0,0 1,41", "0,1 2,3\""]) assert.equal(priceTrendPath(bad), null);
});
test("history ranges reject false dates and prices and count distinct days", () => {
  const now = Date.parse("2026-09-06T12:00:00Z");
  const rows = [
    ["2026-09-05", 10],
    ["2026-09-05T12:00:00Z", 20],
    ["2026-08-01", 900],
    ["2026-09-07", 900],
    ["2026-02-30", 900],
    ["2026-09-04", null],
  ].map(([recordedAt, amount]) => ({ recordedAt, amount, currency: "USD" }));
  const model = cardPriceHistoryWindow({ currency: "USD" }, rows, "1w", now);
  assert.equal(model.points.length, 2);
  assert.equal(model.summary.days, 1);
  assert.equal(model.summary.average, 15);
  assert.equal(
    cardPriceHistoryWindow({ currency: "USD" }, rows, "1d", now).points.length,
    1,
  );
});
test("purchase markers exclude unknown costs, foreign currency and dates outside the chosen window", () => {
  const purchase = {
    type: "purchase",
    date: "2026-09-05",
    totalCost: 40,
    quantity: 2,
    currency: "USD",
  };
  const model = cardPriceHistoryWindow(
    {
      currency: "USD",
      transactions: [
        purchase,
        { ...purchase, costBasisKnown: false },
        { ...purchase, currency: "EUR" },
        { ...purchase, date: "2020-01-01" },
        { ...purchase, totalCost: null },
      ],
    },
    [],
    "1w",
    Date.parse("2026-09-06"),
  );
  assert.equal(model.purchases.length, 1);
  assert.equal(model.purchases[0].y, 20);
  assert.equal(model.basis, null);
});

test("six-month item range excludes older and foreign-currency prices without filling gaps", () => {
  const now=Date.parse("2026-10-03T12:00:00Z");
  const history=[
    {recordedAt:"2026-06-01",amount:100,currency:"EUR"},
    {recordedAt:"2026-03-01",amount:200,currency:"EUR"},
    {recordedAt:"2026-06-02",amount:300,currency:"USD"},
  ];
  const result=cardPriceHistoryWindow({currency:"EUR"},history,"6m",now);
  assert.equal(result.range,"6m");
  assert.deepEqual(result.points.map(point=>point.amount),[100]);
});

test("chart display conversion preserves native observations, dates and transaction facts", () => {
 const now = Date.parse("2026-10-03T12:00:00Z"); const hash = "a".repeat(64);
 const rate = {sourceId:"ecb-eurofxref-daily",sourceUrl:"https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml",base:"EUR",quote:"USD",units:"USD per EUR",rate:1.25,effectiveDate:"2026-10-02",fetchedAt:"2026-10-03T00:00:00.000Z",contentSha256:hash,rateRef:"ecb-eurofxref-daily:2026-10-02:"+hash};
 const model = cardPriceHistoryWindow({currency:"USD",quantity:1,costBasis:100,transactions:[{type:"purchase",date:"2026-09-01",currency:"USD",totalCost:100,quantity:1}]},[{recordedAt:"2026-09-01",amount:150,currency:"USD"},{recordedAt:"2026-10-01",amount:100,currency:"USD"}],"all",now);
 const original = structuredClone(model); const eur = displayHistoryCurrency(model,"EUR",rate,now);
 assert.deepEqual(eur.points.map(p=>p.amount),[120,80]); assert.equal(eur.summary.change,-40); assert.equal(eur.basis,80);
 assert.equal(eur.points[0].nativeAmount,150); assert.equal(eur.points[0].recordedAt,"2026-09-01"); assert.equal(eur.purchases[0].y,80); assert.equal(eur.purchases[0].transaction.totalCost,100); assert.equal(eur.rateRef,rate.rateRef);
 assert.deepEqual(model,original);
 const withSales={...model,observations:[{amount:150,currency:'USD',recordedAt:'2026-09-01',providerVariantId:'ebay:one'}]};
 const convertedSales=displayHistoryCurrency(withSales,'EUR',rate,now).observations;
 assert.equal(convertedSales[0].amount,120);assert.equal(convertedSales[0].nativeAmount,150);assert.equal(convertedSales[0].providerVariantId,'ebay:one');

 const unavailable=displayHistoryCurrency(model,"EUR",null,now); assert.equal(unavailable.conversionUnavailable,true); assert.equal(unavailable.currency,"USD"); assert.deepEqual(unavailable.points.map(p=>p.amount),[150,100]); assert.equal(unavailable.basis,model.basis); assert.deepEqual(unavailable.summary,model.summary); assert.deepEqual(unavailable.purchases,model.purchases);
 assert.deepEqual(displayHistoryCurrency(model,"USD",null,now).points.map(p=>p.amount),[150,100]);
});

test('all-time card chart fits recorded sales instead of an earlier purchase or today', () => {
 const result = cardPriceHistoryWindow({currency:'USD',transactions:[{type:'purchase',date:'2025-03-12',currency:'USD',totalCost:250,quantity:1}]},[{recordedAt:'2026-08-01',amount:1000,currency:'USD'},{recordedAt:'2026-08-31',amount:950,currency:'USD'}],'all',Date.parse('2026-10-10'));
 assert.equal(result.start,Date.parse('2026-08-01'));assert.equal(result.end,Date.parse('2026-08-31'));
 assert.equal(result.purchases.length,1,'ownership evidence remains available');
 const single=cardPriceHistoryWindow({currency:'USD'},[{recordedAt:'2026-08-31',amount:950,currency:'USD'}],'all',Date.parse('2026-10-10'));
 assert.equal(single.end-single.start,86400000);
});


test("daily sale history is order-independent, revision-aware and preserves every transaction", () => {
 const amounts=[4150,4900,4200,5000,4600,4900,3800,3900,3850,3750];
 const evidence=amounts.map((amount,index)=>({transactionKey:'ebay:'+index,soldAt:index<6?'2026-07-20':'2026-09-27',amount,currency:'USD',sourceUrl:'https://www.ebay.com/itm/'+index,saleType:null}));
 const result={evidence,eligibleEvidenceIds:evidence.map(p=>p.transactionKey)};
 const derived=completedSalePriceHistory(result);
 assert.deepEqual(derived.points.map(p=>[p.amount,p.saleCount,p.low,p.high]),[[4750,6,4150,5000],[3825,4,3750,3900]]);
 assert.deepEqual(completedSalePriceHistory({...result,evidence:[...evidence].reverse()}),derived);
 assert.equal(completedSalePriceHistory(result,derived),derived);
 const changed=completedSalePriceHistory({...result,evidence:evidence.map((p,i)=>i===9?{...p,amount:4000}:p)},derived);
 assert.notEqual(changed.sourceKey,derived.sourceKey);assert.equal(changed.points[1].amount,3875);
 const model=cardPriceHistoryWindow({currency:'USD'},derived.points,'all',Date.parse('2026-10-22'));
 assert.equal(model.summary.change,-925);assert.equal(derived.points.flatMap(point=>point.saleIds).length,10);
 assert.equal(new Set(model.points.map(p=>p.x)).size,model.points.length);
 assert.equal(derived.points.every(point=>!Object.hasOwn(point,'observations')),true,'saved daily points reference rather than duplicate sales');
 assert.deepEqual(derived.points.flatMap(point=>point.saleIds).sort(),result.eligibleEvidenceIds.toSorted());
 assert.equal(completedSalePriceHistory({...result,eligibleEvidenceIds:[]}).points.length,0);
 const midnight=completedSalePriceHistory({evidence:[{...evidence[0],soldAt:'2026-09-26T23:30:00-02:00'}],eligibleEvidenceIds:[evidence[0].transactionKey]});
 assert.equal(midnight.points[0].recordedAt,'2026-09-27T00:00:00Z');

 assert.deepEqual(JSON.parse(JSON.stringify(derived)),derived,'derived history is persistable with retained evidence');
 const separated=completedSalePriceHistory({evidence:[...evidence,{...evidence[0],transactionKey:'ebay:eur',currency:'EUR',amount:999}],eligibleEvidenceIds:[...result.eligibleEvidenceIds,'ebay:eur']});
 assert.equal(separated.points.length,3);assert.equal(separated.points.find(p=>p.currency==='EUR').amount,999);
 const sparse=cardPriceHistoryWindow({currency:'USD'},derived.points,'1m',Date.parse('2026-10-22'));
 assert.equal(sparse.points.length,1);assert.equal(sparse.summary.change,null);assert.equal(sparse.points[0].saleCount,4);
});

test("card ranges fit available history without inventing a year of prices", () => {
 const now=Date.parse('2026-10-23T00:00:00Z');
 const rows=['2026-07-20','2026-10-21'].map(recordedAt=>({recordedAt,amount:100,currency:'USD'}));
 const year=cardPriceHistoryWindow({currency:'USD'},rows,'1y',now);
 const all=cardPriceHistoryWindow({currency:'USD'},rows,'all',now);
 assert.equal(year.start,Date.parse('2026-07-20'));
 assert.equal(year.start,all.start);
 assert.equal(year.end,now);
 const older={recordedAt:'2024-01-01',amount:90,currency:'USD'};
 assert.equal(cardPriceHistoryWindow({currency:'USD'},[older,...rows],'all',now).start,Date.parse(older.recordedAt));
 assert.equal(cardPriceHistoryWindow({currency:'USD'},[older,...rows],'1y',now).points.length,2);
 const single=cardPriceHistoryWindow({currency:'USD'},[{...rows[0],recordedAt:'2026-10-23'}],'1y',now);
 assert.equal(single.end-single.start,86400000);
 assert.equal(cardPriceHistoryWindow({currency:'USD'},[],'1y',now).points.length,0);
});

test("preview trends use daily medians, elapsed time and one currency without inventing history", () => {
  const now = Date.parse("2026-11-16T12:00:00Z");
  const point = (recordedAt, amount, currency = "USD") => ({ recordedAt, amount, currency });
  const rows = [point("2026-11-15", 30), point("2026-11-01", 10), point("2026-11-01T12:00:00Z", 20), point("2026-11-01T18:00:00Z", 1000), point("2026-11-08", 25), point("2026-11-17", 900), point("2025-01-01", 900), point("2026-11-02", 900, "EUR"), point("2026-02-30", 900), point("2026-11-04", null)];
  const model = priceTrendPreview(rows, "USD", now);
  assert.equal(model.direction, "up");
  assert.equal(model.percent, 50);
  assert.equal(model.days, 3);
  assert.equal(model.firstDate, "2026-11-01");
  assert.equal(model.lastDate, "2026-11-15");
  assert.match(model.line, /50.00,20.00/);
  assert.equal(priceTrendPreview(rows.slice(0, 1), "USD", now), null);
  assert.equal(priceTrendPreview([point("2026-11-01", 30), point("2026-11-02", 10)], "USD", now).direction, "down");
  assert.equal(priceTrendPreview([point("2026-11-01", 30), point("2026-11-02", 30)], "USD", now).line, "0.00,20.00 100.00,20.00");
  assert.equal(priceTrendPreview([point("2026-11-01", 0), point("2026-11-02", 30)], "USD", now).percent, null);
});

test("thin recent trading uses dated saved history and dense previews preserve the endpoints and extremes", () => {
  const now = Date.UTC(2026, 10, 23), day = 86400000;
  const point = (ago, amount) => ({ recordedAt: new Date(now - ago * day).toISOString(), amount, currency: "USD" });
  const saved = priceTrendPreview([point(365, 75), point(180, 100), point(2, 150)], "USD", now);
  assert.equal(saved.savedRange, true);
  assert.equal(saved.percent, 100);
  const dense = priceTrendPreview(Array.from({ length: 91 }, (_, i) => point(90 - i, i === 40 ? 175 : 100 + i % 3)), "USD", now);
  assert.equal(dense.savedRange, false);
  assert.ok(dense.line.split(" ").length <= 26);
  assert.match(dense.line, /,4.00(?: |$)/);
});

test("long slab charts and previews use a median of actual sales per UTC week, with short ranges staying daily", () => {
  const monday = Date.UTC(2026, 9, 5), day = 86400000;
  const saleDays = [0, 1, 2, 7, 8, 14, 15, 56, 57, 58, 61, 62];
  const history = saleDays.map(offset => {
    const prices = offset === 0 ? [100, 100, 100, 100, 100] : [offset < 56 ? 200 : 300];
    const recordedAt = new Date(monday + offset * day).toISOString();
    return {
      recordedAt, amount: prices[0], currency: "USD", granularity: "daily_median", saleCount: prices.length,
      observations: prices.map(amount => ({ amount, currency: "USD", recordedAt })),
    };
  });
  const now = monday + 63 * day;
  const model = cardPriceHistoryWindow({currency: "USD"}, history, "all", now);
  assert.deepEqual(model.weeklyPoints.map(p => [p.amount, p.saleCount]), [[100, 7], [200, 2], [200, 2], [300, 5]]);
  assert.equal(model.observations.length, 16);
  assert.equal(model.summary.change, 200);
  const preview = priceTrendPreview(history, "USD", now);
  assert.equal(preview.weekly, true);
  assert.equal(preview.change, model.summary.change);
  assert.equal(preview.segments.length, 2);
  assert.equal(preview.firstDate, "2026-10-05");
  assert.equal(cardPriceHistoryWindow({currency: "USD"}, history, "1m", now).weeklyPoints, null);
  assert.equal(cardPriceHistoryWindow({currency: "USD"}, history.map(day => ({...day, observations: []})), "all", now).weeklyPoints, null);
});

test("empty stretches retain their exact transaction dates and never become priced days", () => {
  const history = ["2026-09-07", "2026-10-09", "2026-11-08"].map((date, index) => ({
    recordedAt: date, granularity: "daily_median", saleCount: 1, currency: "USD", amount: 100 + 20 * index,
    observations: [{ recordedAt: date, amount: 100 + 20 * index, currency: "USD" }],
  }));
  const model = cardPriceHistoryWindow({ currency: "USD" }, history, "all", Date.parse("2026-11-09"));
  assert.deepEqual(model.intervals, [{
    from: Date.parse("2026-09-07"), until: Date.parse("2026-10-09"), days: 32, rightIndex: 1,
  }]);
  assert.equal(model.summary.days, 3);
  assert.equal(model.summary.average, 120);
  assert.equal(model.observations.length, 3);
  assert.deepEqual(cardPriceHistoryWindow({}, history, "1m", Date.parse("2026-11-09")).intervals, []);
  assert.deepEqual(cardPriceHistoryWindow({}, history.map(p => ({ ...p, granularity: "raw" })),
    "all", Date.parse("2026-11-09")).intervals, []);
});

test("thin weekly markets use a trailing 14-day transaction median on observed days only", () => {
  const start = Date.UTC(2026, 5, 1), day = 86400000;
  const buckets = [[0, 42], [1, 99], [7, 100, 100, 100], [10, 102], [14, 500], [15, 105],
    [21, 100], [28, 99], [35, 100], [42, 101], [49, 100], [84, 90]];
  const history = buckets.map(([offset,...prices]) => {
    const recordedAt = new Date(start + offset * day).toISOString();
    return { recordedAt, currency:"USD", amount:prices[0], granularity:"daily_median", saleCount:prices.length,
      observations:prices.map(amount => ({recordedAt, amount, currency:"USD"})) };
  });
  const now = start + 85 * day;
  const model = cardPriceHistoryWindow({currency:"USD"}, history, "all", now);
  assert.equal(model.weeklyPoints, null);
  assert.equal(model.rollingPoints.length, 9);
  assert.deepEqual(model.rollingPoints.map(p => (p.x-start)/day), [1,10,15,21,28,35,42,49,84]);
  // The 14th day before the current observation is out of range.
  assert.equal(model.rollingPoints[2].amount, 101);
  assert.equal(model.rollingPoints[2].saleCount, 6);
  assert.equal(model.rollingPoints[2].windowStart, start + 7*day);
  assert.equal(model.rollingPoints.at(-1).amount, 90);
  assert.equal(model.rollingPoints.at(-1).saleCount, 1);
  assert.equal(model.intervals[0].days, 35);
  assert.equal(model.observations.length, 14);
  assert.ok(model.observations.some(sale => sale.amount === 500));
  const preview = priceTrendPreview(history, "USD", now);
  assert.equal(preview.rolling, true);
  assert.equal(preview.change, model.summary.change);
  assert.equal(preview.segments.length, 2);
  assert.equal(cardPriceHistoryWindow({currency:"USD"}, history, "1m", now).rollingPoints, null);
});

test("long guide charts retain real date spacing, every observation and changes of method", () => {
  const dates=["2022-11-12","2022-11-13","2023-12-14","2023-12-15","2023-12-16"];
  const rows=dates.map((recordedAt,i)=>({ recordedAt,amount:37+i,currency:"USD",archive:i<3 }));
  const plot=guideChart(rows);
  assert.equal(plot.positions.length,5);
  assert.equal(plot.paths.length,3);
  assert.deepEqual(plot.paths.map(p=>p.archive),[true,true,false]);
  assert.ok(plot.paths[0].stroke && plot.paths[2].stroke);
  assert.equal(plot.paths[1].x,plot.positions[2].x);
  assert.equal(plot.gapDays,395);
  const {positions} = plot;
  const connector = (a,b) => "M"+a.x+","+a.y+"L"+b.x+","+b.y;
  assert.equal(plot.bridges,connector(positions[1],positions[2]));
  const switchMethod = guideChart(rows.map((r,i)=>({...r,snapshot:i<2})));
  assert.equal(switchMethod.bridges,"");
  const monthly = [rows[0],{recordedAt:"2023-01-17",amount:52,archive:true}];
  assert.equal(guideChart(monthly,true).bridges,"");
  assert.equal(guideChart(monthly).bridges,"M0,37L100,3");
  assert.equal(plot.low,37);
  assert.equal(plot.high,41);
  assert.equal(closestGuideDay(plot.positions,8),1);
  assert.equal(closestGuideDay(plot.positions,90),2);
  assert.equal(closestGuideDay(plot.positions,-1),0);
  assert.equal(closestGuideDay(plot.positions,102),4);
  assert.deepEqual(guideChart([rows[0]]).positions,[{x:50,y:20}]);
  assert.equal(guideChart([]),null);
});

test("multi-year controls use real anniversaries and never restrict All time", () => {
  const now=Date.parse("2024-02-29T19:59:59Z");
  const points=["2018-11-12","2019-02-27","2019-02-28","2021-02-28","2023-03-01"].map(recordedAt=>({recordedAt,amount:12,currency:"USD"}));
  const periods=rows=>historyPeriods(rows,now).map(([key])=>key);
  assert.deepEqual(periods(points),["1m","6m","1y","5y","all"]);
  assert.deepEqual(periods(points.slice(2)),["1m","6m","1y","3y","all"]);
  assert.deepEqual(periods(points.slice(3)),["1m","6m","1y","all"]);
  assert.equal(historyCutoff("5y",now),Date.parse("2019-02-28"));
  assert.equal(cardPriceHistoryWindow({},points,"5y",now).points.length,3);
  assert.equal(cardPriceHistoryWindow({},points,"3y",now).points.length,2);
  assert.equal(cardPriceHistoryWindow({},points,"all",now).points.length,5);
});

test("a dense mixed chart averages observed daily medians over seven UTC days, resets after gaps and stays reversible", () => {
  const start = Date.parse("2025-01-01");
  const days = [0,1,2,4,5,6,7,8,9,10,53,54,55,56,57,58,59,60,61,62];
  const points = days.map(i => ({currency:"USD", granularity:"daily_median", saleCount:i+1, amount:100+i,
    recordedAt:new Date(start+i*86400000).toISOString().slice(0,10), summarySource:"pokeinvest"}));
  const model = cardPriceHistoryWindow({currency:"USD"},points,"all",start+66*86400000);
  const saved = structuredClone(model);
  const chart = saleDayView(model);
  assert.deepEqual(model,saved);
  assert.deepEqual(chart.dailyAverage.map(p=>p.x),model.points.map(p=>p.x));
  assert.equal(chart.dailyAverage[0].amount,100);
  assert.equal(chart.dailyAverage[6].count,6);
  assert.equal(chart.dailyAverage[6].amount,(101+102+104+105+106+107)/6);
  assert.equal(chart.dailyAverage[10].amount,153);
  assert.equal(chart.dailyAverage[10].count,1);
  assert.equal(chart.dailyAverage.at(-1).amount,159);
  assert.equal(chart.summary.change,59);
  assert.equal(chart.points.at(-1).amount,162);
  assert.equal(chart.summary.high,162);
  const daily = saleDayView(model,true);
  assert.equal(daily.summary.change,62);
  assert.equal(daily.dailyAverage,undefined);
  assert.equal(daily.canShowDaily,true);
  const short = cardPriceHistoryWindow({currency:"USD"},points,"1m",start+66*86400000);
  assert.equal(saleDayView(short),short);
  const nonSale = {...model,points:model.points.map(point=>({...point,summarySource:null}))};
  assert.equal(saleDayView(nonSale),nonSale);
  const sparse = {...model,points:model.points.map((point,i)=>({...point,x:start+i*10*86400000}))};
  assert.equal(saleDayView(sparse),sparse);
});

test("raw guides share time positions without manufacturing prices on empty dates", () => {
  const domain = {start: Date.parse("2022-02-01"), end: Date.parse("2022-02-11")};
  const usd = [{recordedAt:"2022-02-01",amount:100}, {recordedAt:"2022-02-08",amount:125}];
  const eur = [{recordedAt:"2022-02-08",amount:39}, {recordedAt:"2022-02-11",amount:13}];
  const first = guideChart(usd, false, domain), second = guideChart(eur, false, domain);
  assert.deepEqual(first.positions.map(p => p.x), [0, 70]);
  assert.deepEqual(second.positions.map(p => p.x), [70, 100]);
  assert.equal(first.high,125);
  assert.equal(second.high,39);
  assert.deepEqual(guideChart(eur.slice(0,1), false, domain).positions, [{x:70,y:20}]);
});

test("independent archive scales keep bounds, dates and exact prices at every zoom", () => {
  for(const [a,b] of [[.01,.01],[.07,.09],[2400,2400],[33.12,217.55],[1001001,1001003],[1010,5000]]) {
    const {min,max,ticks,labels}=historyPriceAxis(a,b,"USD");
    assert(min<=a && max>b && min>=0);
    assert(ticks.length >= 3 && ticks.length<=6);
    assert(ticks.every((v,i)=>v>=min-1e-8 && v<=max+1e-8 && (i===0 || ticks[i-1]<v)));
    assert.equal(new Set(labels).size,ticks.length);
  }
  const days=["2021-01-14","2021-01-15","2025-06-10","2025-06-11","2025-06-20"].map(Date.parse);
  const {x,breaks,compressed}=historyTimeScale(days);
  assert.deepEqual(breaks,[2]);
  assert(compressed && x[0]===0 && x.at(-1)===100 && x[2]-x[1]<10);
  const ticks=historyTimeLabels(days,x);
  assert.equal(ticks[0].text,"Jan 2021");
  assert.equal(ticks.at(-1).text,"Jun 2025");
  assert.equal(historyTimeScale(days.slice(0,2)).compressed,false);
  assert.deepEqual(historyTimeScale([]).x,[]);
  assert.deepEqual(historyTimeScale([days[0]]).x,[50]);
  const chart=guideChart(days.map((day,i)=>({recordedAt:new Date(day).toISOString().slice(0,10),amount:100+i})),false,null,"USD");
  assert.equal(chart.positions.length,days.length);
  assert.equal(chart.paths.length,2);
  assert.equal(chart.time.compressed,true);
  assert.equal(chart.positions[0].x,0);
  assert.equal(chart.positions.at(-1).x,100);
});

test("sparse multi-year sales preserve separate targets for old records and real date labels", () => {
  const days = ["2017-05-24","2017-11-30","2018-05-29","2018-06-27","2018-08-30",
    "2019-06-28","2019-07-31","2019-11-01","2020-05-28","2021-04-28","2021-06-29",
    "2021-08-09","2023-06-01","2026-02-17","2026-11-15"].map(Date.parse);
  const gaps = new Set(days.map((_,i)=>i).filter(i => i && i!==3));
  const {x,breaks,compressed}=historyTimeScale(days,undefined,gaps);
  assert.equal(compressed,true);
  assert.deepEqual(breaks,[...gaps]);
  assert.equal(x[0],0);
  assert.equal(x.at(-1),100);
  for(const [i,pos] of x.entries()){
    assert.equal(closestGuideDay(x,pos),i);
    if(i) assert(pos-x[i-1]>2.5);
  }
  assert(x[3]-x[2] < x[4]-x[3] && x[4]-x[3] < x[13]-x[12]);
  const labels = historyTimeLabels(days,x).filter(t=>!t.extra);
  assert.equal(labels[0].text,"May 2017");
  assert.equal(labels.at(-1).text,"Nov 2026");
  assert(labels.slice(1,-1).every(t=>Math.abs(t.x-50)<=9));
  const edges=historyTimeLabels(days.slice(0,4),[0,25,74,100]).filter(t=>!t.extra);
  assert.deepEqual(edges.map(t=>t.i),[0,3]);
});
