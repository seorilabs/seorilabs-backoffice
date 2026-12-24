import { Prisma } from "@prisma/client";
import { dbDay, toDbDay } from "@/lib/analytics/metric-day";
import { unifiedMetricRowSchema, type UnifiedMetricRow } from "@/lib/analytics/unified-metrics";
import { bookSalesObservation, makeBookSalesStore } from "@/lib/book-sales/service";
import type { BookSalesSnapshot } from "@/lib/book-sales/contract";
import { latestPlaySales, type PlaySale } from "./play-sales";
import { mergeRevenue, revenueWindow, type RevenueCell } from "./revenue";
import type { RevenueBasis } from "./revenue-presentation";

const APPLE_PURCHASES = "App Store Purchases Standard";
const ADMOB_REPORT = "network_country_format_ad_unit";
/** 하루 한 번 수집하므로 이보다 오래된 시도는 오늘 아침 수집이 빠진 것이다. */
const FRESH_MS = 36 * 3_600_000;
const formats: Record<string, string> = { ebook: "전자책", paperback: "종이책", hardcover: "양장본" };
type AppNames = ReadonlyMap<string, string>;

const applePurchaseKinds: Record<string, "app" | "iap"> = { "app purchase": "app", "in-app purchase": "iap" };
/** 처음 보는 구매 종류는 짐작해 넣지 않고 건수만 돌려준다. 보고는 나머지로 보내고 그 건수를 경고한다. */
export function applePurchaseCells(day: string, app: { id: string; name: string }, rows: readonly UnifiedMetricRow[]): { cells: RevenueCell[]; unclassified: number } {
  let unclassified = 0;
  const cells = rows.flatMap((row): RevenueCell[] => {
    if (row.value === null) return [];
    const category = applePurchaseKinds[(row.dimensions["Purchase Type"] ?? "").toLowerCase()];
    if (!category) { if (row.metric === "purchases") unclassified += row.value; return []; }
    const cell = { category, store: "App Store", id: app.id, product: app.name, day, unit: "건", units: 0, currency: "USD", amount: "0", net: "0" } satisfies RevenueCell;
    if (row.metric === "purchases") return [{ ...cell, units: row.value }];
    if (row.metric === "purchase_sales") return [{ ...cell, amount: new Prisma.Decimal(row.value).toFixed() }];
    if (row.metric === "purchase_proceeds") return [{ ...cell, net: new Prisma.Decimal(row.value).toFixed() }];
    return [];
  });
  return { cells, unclassified };
}
export function playSaleCells(sales: readonly PlaySale[], names: AppNames): RevenueCell[] {
  return sales.map((sale) => ({ category: sale.kind, store: "Google Play", id: sale.packageName, product: names.get(sale.packageName) ?? sale.title, day: sale.day, unit: "건", units: sale.units, currency: sale.currency, amount: sale.amount, net: null }));
}
/** 주문 행은 같은 판매를 다르게 관측한 값이라 로열티와 함께 세지 않는다. */
export function bookCells(snapshot: BookSalesSnapshot | null): RevenueCell[] {
  return (snapshot?.rows ?? []).flatMap((row): RevenueCell[] => {
    // 긴 부제는 떼고 본제목과 판형만 보인다. 상품 구분은 ASIN으로 한다.
    const title = row.title.split(":")[0].trim() || row.title;
    const base = { category: "book", store: "KDP", id: row.identifier, day: row.date, net: null } as const;
    if (row.kind === "royalty") return [{ ...base, product: `${title} (${formats[row.format]})`, unit: "권", units: row.netUnits, currency: row.currency, amount: row.royalty }];
    if (row.kind === "kenp" && row.pagesRead) return [{ ...base, product: title, unit: "쪽", units: row.pagesRead, currency: null, amount: null }];
    return [];
  });
}
export function consoleCells(row: { appId: string; name: string; day: string; iaaEarningKrw: number | null; iapTrxAmountKrw: number | null; iapSettlementKrw: number | null }): RevenueCell[] {
  // 추정 수익이 1원 미만으로 다시 계산된 것을 새 수익으로 알리지 않는다.
  const won = (value: number) => String(Math.round(value));
  const base = { store: "앱인토스", id: row.appId, product: row.name, day: row.day, unit: null, units: null, currency: "KRW" };
  return [
    ...(row.iaaEarningKrw ? [{ ...base, category: "ad" as const, amount: won(row.iaaEarningKrw), net: null }] : []),
    ...(row.iapTrxAmountKrw ? [{ ...base, category: "iap" as const, amount: won(row.iapTrxAmountKrw), net: row.iapSettlementKrw === null ? null : won(row.iapSettlementKrw) }] : []),
  ];
}

/** 광고 단위별 추정치를 앱의 하루로 합친 뒤 센트로 맞춘다. 센트 미만의 재계산은 새 수익이 아니다. */
export function admobCells(day: string, app: { id: string; name: string }, rows: readonly UnifiedMetricRow[]): RevenueCell[] {
  const totals = new Map<string, Prisma.Decimal>();
  for (const row of rows) if (row.metric === "ad_estimated_revenue" && row.value !== null && row.currency) totals.set(row.currency, (totals.get(row.currency) ?? new Prisma.Decimal(0)).plus(row.value));
  return [...totals].map(([currency, value]) => ({ currency, value: value.toDecimalPlaces(2) })).filter(({ value }) => !value.isZero())
    .map(({ currency, value }) => ({ category: "ad", store: "AdMob", id: app.id, product: app.name, day, unit: null, units: null, currency, amount: value.toFixed(), net: null }));
}

/** 같은 날짜의 잠정본과 확정본을 더하지 않도록 가장 최근 처리본만 읽는다. */
async function latestReportRows(db: Prisma.TransactionClient, source: string, reportType: string, from: string, through: string) {
  const ids = await db.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM (
      SELECT id, ROW_NUMBER() OVER (PARTITION BY accountId, resourceId, periodStart, periodEnd, timeZone ORDER BY processingDate DESC, createdAt DESC, id DESC) AS position
      FROM metric_report_batch
      WHERE source = ${source} AND reportType = ${reportType} AND periodStart >= ${toDbDay(from)} AND periodStart <= ${toDbDay(through)}
    ) ranked WHERE position = 1`;
  const batches = await db.metricReportBatch.findMany({ where: { id: { in: ids.map((row) => row.id) } }, select: { appId: true, resourceId: true, periodStart: true, rows: true } });
  return batches.map((batch) => ({ appId: batch.appId, resourceId: batch.resourceId, day: dbDay(batch.periodStart), rows: unifiedMetricRowSchema.array().parse(batch.rows) }));
}

/** 숨긴 앱의 판매도 번 돈이다. 앱 상태로 거르지 않아 앱을 숨긴 날 환불로 보이지 않는다. */
export async function readRevenue(day: string, now: Date, db: Prisma.TransactionClient): Promise<{ cells: RevenueCell[]; basis: RevenueBasis }> {
  const { month, from, through } = revenueWindow(day), months = [from.slice(0, 7), month];
  const apps = await db.app.findMany({ select: { id: true, displayName: true, playPackage: true } });
  const names = new Map(apps.map((app) => [app.id, app.displayName]));
  const packages = new Map(apps.flatMap((app) => app.playPackage ? [[app.playPackage, app.displayName] as const] : []));
  const nameOf = (appId: string) => names.get(appId) ?? "등록되지 않은 앱";
  const fresh = new Date(now.getTime() - FRESH_MS), cells: RevenueCell[] = [];

  let unclassified = 0;
  for (const batch of await latestReportRows(db, "apple-analytics", APPLE_PURCHASES, from, through)) {
    const purchases = applePurchaseCells(batch.day, { id: batch.appId, name: nameOf(batch.appId) }, batch.rows);
    cells.push(...purchases.cells); unclassified += purchases.unclassified;
  }
  for (const batch of await latestReportRows(db, "admob", ADMOB_REPORT, from, through)) cells.push(...admobCells(batch.day, { id: batch.resourceId, name: nameOf(batch.appId) }, batch.rows));
  const appleRuns = await db.sourceCollectionRun.findMany({ where: { source: "apple-analytics", startedAt: { gte: fresh, lte: now }, status: { not: "running" } }, orderBy: { startedAt: "desc" }, select: { appId: true, target: true, status: true, dataThrough: true } });
  const apple = [...new Map([...appleRuns].reverse().map((run) => [`${run.appId}:${run.target}`, run])).values()];

  let playFailed = false, playUpdated: string | null = null;
  for (const { latest, ok, coverage } of await latestPlaySales(now, db)) {
    if (!ok || !latest || latest.startedAt < fresh) playFailed = true;
    if (!coverage) continue;
    cells.push(...playSaleCells(coverage.sales, packages));
    const updated = coverage.files.find((file) => file.month === month)?.updatedAt?.slice(0, 10);
    if (updated && (!playUpdated || updated > playUpdated)) playUpdated = updated;
  }

  const store = makeBookSalesStore(db), books = [];
  for (const target of months) books.push(await bookSalesObservation(target, now, store));
  for (const book of books) cells.push(...bookCells(book.snapshot));
  const currentBook = books[1], bookEnd = currentBook.snapshot?.periodEnd ?? null;

  const consoleRows = await db.appConsoleMetricDaily.findMany({ where: { date: { gte: toDbDay(from), lte: toDbDay(through) }, OR: [{ iaaEarningKrw: { gt: 0 } }, { iapTrxAmountKrw: { gt: 0 } }] }, select: { appId: true, date: true, iaaEarningKrw: true, iapTrxAmountKrw: true, iapSettlementKrw: true } });
  for (const row of consoleRows) cells.push(...consoleCells({ ...row, day: dbDay(row.date), name: nameOf(row.appId) }));
  const ledger = await db.metricCollectionLedger.groupBy({ by: ["state"], where: { source: "ait_console", day: toDbDay(through), state: { not: "not_applicable" } }, _count: { _all: true } });
  const ledgerCount = (states?: string[]) => ledger.filter((row) => !states || states.includes(row.state)).reduce((total, row) => total + row._count._all, 0);

  return {
    cells: mergeRevenue(cells).filter((cell) => months.includes(cell.day.slice(0, 7)) && cell.day <= through),
    basis: {
      appStore: { through: apple.reduce<string | null>((latest, run) => { const value = run.dataThrough ? dbDay(run.dataThrough) : null; return value && (!latest || value > latest) ? value : latest; }, null),
        failed: apple.filter((run) => ["failed", "needs_input"].includes(run.status)).length, waiting: apple.filter((run) => run.status === "not_landed").length, unclassified },
      play: { failed: playFailed, updatedDay: playUpdated },
      kdp: { failed: !["observed", "empty"].includes(currentBook.state), through: bookEnd && bookEnd > through ? through : bookEnd },
      console: { day: through, landed: ledgerCount(["observed", "empty"]), expected: ledgerCount() },
    },
  };
}
