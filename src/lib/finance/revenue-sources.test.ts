import assert from "node:assert/strict";
import test from "node:test";
import type { UnifiedMetricRow } from "@/lib/analytics/unified-metrics";
import { admobCells, applePurchaseCells, bookCells, consoleCells, playSaleCells } from "./revenue-sources";
import { mergeRevenue } from "./revenue";
import type { BookSalesSnapshot } from "@/lib/book-sales/contract";

const metric = (name: string, value: number | null, type: string, currency: string | null = null) => ({ metric: name, value, numerator: null, denominator: null, currency, dimensions: { "Purchase Type": type }, state: "observed", valueStatus: "analyzable" }) as unknown as UnifiedMetricRow;
const app = { id: "app-a", name: "게임 A" };

test("App Store의 앱 판매와 인앱결제를 나누고 한 구매의 세 지표를 한 칸으로 합친다", () => {
  const purchases = applePurchaseCells("2026-12-23", app, [
    metric("purchases", 1, "App purchase"), metric("purchase_sales", 2.99, "App purchase", "USD"), metric("purchase_proceeds", 2.1, "App purchase", "USD"),
    metric("purchases", 2, "In-app purchase"), metric("purchase_sales", 1.98, "In-app purchase", "USD"), metric("purchase_proceeds", 1.4, "In-app purchase", "USD"),
    metric("purchases", null, "In-app purchase"), metric("purchases", 3, "Bundle"), metric("purchase_sales", 9, "Bundle", "USD"),
  ]);
  const cells = mergeRevenue(purchases.cells);
  assert.deepEqual(cells.map((cell) => [cell.category, cell.units, cell.amount, cell.net]), [["app", 1, "2.99", "2.1"], ["iap", 2, "1.98", "1.4"]]);
  assert.equal(purchases.unclassified, 3, "처음 보는 종류는 넣지 않고 건수를 알린다");
});

test("Play 상품을 등록된 앱 이름으로 묶고 등록되지 않은 앱은 원래 이름을 쓴다", () => {
  const sale = { day: "2026-12-03", packageName: "com.example.gamea", title: "코인 (게임 A)", kind: "iap" as const, sku: "coin", currency: "KRW", units: 1, amount: "3300" };
  const cells = mergeRevenue(playSaleCells([sale, { ...sale, sku: "gem" }, { ...sale, packageName: "com.example.new", title: "새 게임", kind: "app" }], new Map([["com.example.gamea", "게임 A"]])));
  assert.deepEqual(cells.map((cell) => [cell.product, cell.category, cell.units, cell.amount]), [["게임 A", "iap", 2, "6600"], ["새 게임", "app", 1, "3300"]]);
});

test("책은 로열티로 세고 같은 판매의 주문 행을 더하지 않는다", () => {
  const base = { date: "2026-12-10", title: "그림책 B: 긴 부제", identifier: "B000000001", marketplace: "Amazon.com" };
  const cells = bookCells({ rows: [
    { ...base, kind: "royalty", format: "paperback", unitsSold: 2, refunds: 1, netUnits: 1, royalty: "1.79", currency: "USD", transactionType: "Standard" },
    { ...base, kind: "orders", format: "unknown", paidUnits: 2, freeUnits: 0 },
    { ...base, kind: "kenp", format: "ebook", pagesRead: 120, pagesListened: 0 },
  ] } as unknown as BookSalesSnapshot);
  assert.deepEqual(cells.map((cell) => [cell.product, cell.unit, cell.units, cell.amount]), [["그림책 B (종이책)", "권", 1, "1.79"], ["그림책 B", "쪽", 120, null]]);
  assert.deepEqual(bookCells(null), []);
});

test("광고 추정치의 원·센트 미만 재계산을 새 수익으로 만들지 않는다", () => {
  const row = { appId: "app-a", name: "게임 A", day: "2026-12-24", iapTrxAmountKrw: 3300, iapSettlementKrw: 2805.4 };
  assert.deepEqual(consoleCells({ ...row, iaaEarningKrw: 100.2 }), consoleCells({ ...row, iaaEarningKrw: 99.8 }));
  assert.deepEqual(consoleCells({ ...row, iaaEarningKrw: 100 }).map((cell) => [cell.category, cell.amount, cell.net]), [["ad", "100", null], ["iap", "3300", "2805"]]);
  const ad = (value: number) => metric("ad_estimated_revenue", value, "", "USD");
  assert.deepEqual(admobCells("2026-12-24", app, [ad(0.121), ad(0.122)]).map((cell) => cell.amount), ["0.24"]);
  assert.deepEqual(admobCells("2026-12-24", app, [ad(0.001)]), []);
});
