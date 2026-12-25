import assert from "node:assert/strict";
import { prisma } from "@/lib/prisma";
import { toDbDay } from "@/lib/analytics/metric-day";
import { metricSourceInventory } from "@/lib/analytics/source-inventory";
import { ingestBookSales } from "@/lib/book-sales/service";
import { PLAY_SALES_ACCOUNTS, PLAY_SALES_SOURCE } from "@/lib/finance/play-sales";
import { sendRevenueReport } from "@/lib/finance/revenue-report";
import { reportDecision } from "@/lib/notifications/report-policy";

// 실제 account·provider를 사용하지 않는다. 이름과 금액은 모두 가상이며 격리 DB에서만 수행한다.
async function main() {
  const database = new URL(process.env.DATABASE_URL ?? "");
  assert.ok(["127.0.0.1", "localhost"].includes(database.hostname) && /qa|test/.test(database.pathname), "격리 QA DB가 필요합니다.");
  assert.equal(await prisma.sourceCollectionRun.count(), 0, "새 격리 DB를 사용하세요. 기존 자료를 지우지 않습니다.");
  const app = await prisma.app.create({ data: { id: "qa-revenue", slug: "qa-revenue", displayName: "게임 A", repoFullName: "qa/qa-revenue", repoId: 990000613n, type: "GAME", engine: "GODOT", marketTargets: ["play", "appstore"], playPackage: "com.example.gamea", iosBundle: "com.example.gamea" } });

  let version = 0;
  const purchase = async (day: string, processingDate: string, sales: number, units = 1) => prisma.metricReportBatch.create({ data: {
    appId: app.id, configRevisionId: "qa", connectionId: "apple", source: "apple-analytics", accountId: "issuer", resourceId: "1", reportType: "App Store Purchases Standard",
    periodStart: toDbDay(day), periodEnd: toDbDay(day), grain: "daily", timeZone: "UTC", processingDate: toDbDay(processingDate), sourceVersion: String(++version), sourceHash: "a".repeat(64),
    sourceUri: "https://api.appstoreconnect.apple.com/v1/analyticsReportInstances/qa", dedupeKey: String(version).padStart(64, "0"), runId: "qa",
    rows: ([["purchases", units, null], ["purchase_sales", sales, "USD"], ["purchase_proceeds", sales * 0.7, "USD"]] as const).map(([metric, value, currency]) => ({ metric, value, numerator: null, denominator: null, currency, dimensions: { "Purchase Type": "App purchase" }, state: "observed", valueStatus: "analyzable" })),
  } });
  const play = async (startedAt: string, sales: object[], status = "observed") => {
    for (const [index, target] of PLAY_SALES_ACCOUNTS.entries()) await prisma.sourceCollectionRun.create({ data: { source: PLAY_SALES_SOURCE, target, startedAt: new Date(startedAt), completedAt: new Date(startedAt),
      status: index ? "not_landed" : status, ...(["failed", "needs_input"].includes(status) && !index ? { errorCode: status === "failed" ? "PLAY_SALES_READ_FAILED" : "PLAY_SALES_PERMISSION_REQUIRED" } : { coverage: { files: [{ month: "2026-11", generation: null, updatedAt: null }, { month: "2026-12", generation: index ? null : "1", updatedAt: index ? null : "2026-12-23T00:00:00.000Z" }], sales: index ? [] : JSON.parse(JSON.stringify(sales)) } }) } });
  };
  const book = (capturedAt: string, runId: string, units: number) => ingestBookSales({ schemaVersion: 1, account: "kdp-wellknowngeek", month: "2026-12", capturedAt, runId, kind: "snapshot", periodEnd: capturedAt.slice(0, 10), sourceHash: "b".repeat(64),
    rows: [{ kind: "royalty", date: "2026-12-20", title: "그림책 B", identifier: "B000000001", marketplace: "Amazon.com", format: "paperback", unitsSold: units, refunds: 0, netUnits: units, royalty: (units * 1.5).toFixed(2), currency: "USD", transactionType: "Standard" }] }, new Date(capturedAt));
  const ads = (day: string, value: number) => prisma.metricReportBatch.create({ data: {
    appId: app.id, configRevisionId: "qa", connectionId: "admob", source: "admob", accountId: "publisher", resourceId: "admob-app", reportType: "network_country_format_ad_unit",
    periodStart: toDbDay(day), periodEnd: toDbDay(day), grain: "daily", timeZone: "America/Los_Angeles", processingDate: toDbDay(day), sourceVersion: String(++version), sourceHash: "a".repeat(64),
    sourceUri: "https://admob.googleapis.com/v1/accounts/qa/networkReport:generate", dedupeKey: String(version).padStart(64, "0"), runId: "qa",
    rows: [{ metric: "ad_estimated_revenue", value, numerator: null, denominator: null, currency: "KRW", dimensions: {}, state: "observed", valueStatus: "provisional" }],
  } });
  // 수집을 끝낸 앱인토스의 저장 자료. 원장이 실패로 남아 있어도 보고에 나오면 안 된다.
  const endedConsole = async (day: string) => {
    await prisma.appConsoleMetricDaily.create({ data: { appId: app.id, miniAppId: 1, date: toDbDay(day), iaaEarningKrw: 700, iapTrxAmountKrw: 900 } });
    await prisma.metricCollectionLedger.create({ data: { source: "ait_console", appId: app.id, listingId: 1, day: toDbDay(day), state: "failed", observedAt: new Date(`${day}T23:30:00Z`) } });
  };
  const text = async (day: string) => (await prisma.notificationEvent.findUniqueOrThrow({ where: { dedupeKey: `revenue-report:${day}` } }));
  const body = async (day: string) => ((await text(day)).payload as { text: string }).text;

  // 첫날: 같은 구매의 잠정본과 확정본을 더하지 않는다.
  await purchase("2026-12-21", "2026-12-21", 2.99); await purchase("2026-12-21", "2026-12-22", 2.99);
  await prisma.sourceCollectionRun.create({ data: { source: "apple-analytics", target: "apple", appId: app.id, status: "observed", startedAt: new Date("2026-12-23T23:00:00Z"), dataThrough: toDbDay("2026-12-22") } });
  const coin = { day: "2026-12-18", packageName: "com.example.gamea", title: "코인 (게임 A)", kind: "iap", sku: "coin", currency: "KRW", units: 1, amount: "3300" };
  await play("2026-12-23T23:00:00Z", [coin]);
  await book("2026-12-23T23:00:00Z", "86c49447-08b4-4989-bd01-910a2bd7070d", 2);
  await ads("2026-12-23", 1000); await endedConsole("2026-12-23");
  const firstAt = new Date("2026-12-24T00:00:00Z");
  await sendRevenueReport(firstAt);
  const first = await body("2026-12-24");
  assert.match(first, /첫 보고라/);
  assert.match(first, /📱 앱 판매\*\* · 12월 1건 · \$2\.99\n- 게임 A · App Store \*\*1건 · \$2\.99\*\* \(수수료 뒤 \$2\.09\) · 12-21/);
  assert.match(first, /📚 책 판매\*\* · 12월 2권 · \$3\n- 그림책 B \(종이책\) · KDP \*\*2권 · \$3\*\* · 12-20/);
  assert.match(first, /💎 인앱결제\*\* · 12월 1건 · 3,300원\n- 게임 A · Google Play \*\*1건 · 3,300원\*\* · 12-18/);
  assert.match(first, /📺 광고\*\* · 12월 1,000원/);
  const event = await text("2026-12-24");
  assert.ok(reportDecision({ kind: event.kind, dedupeKey: event.dedupeKey, payload: event.payload }).send);
  assert.deepEqual((await prisma.notificationDelivery.findMany({ where: { eventId: event.id } })).map((row) => [row.provider, row.destinationKey]), [["SLACK", "app-ops"]]);
  assert.equal(await prisma.notificationEvent.count({ where: { dedupeKey: { startsWith: "book-sales-change:" } } }), 0, "책 판매를 따로 알리지 않는다");

  // 이튿날: 늦게 들어온 판매만 싣고, Play 수집이 실패해도 확인된 결제를 환불로 바꾸지 않는다.
  await purchase("2026-12-20", "2026-12-23", 4.99); await play("2026-12-24T23:00:00Z", [], "failed");
  await book("2026-12-24T23:00:00Z", "846aeab9-c873-4de5-ab97-3e5d2452abec", 2);
  await ads("2026-12-24", 500);
  const secondAt = new Date("2026-12-25T00:00:00Z");
  await sendRevenueReport(secondAt);
  const second = await body("2026-12-25");
  assert.match(second, /📱 앱 판매\*\* · 12월 2건 · \$7\.98\n- 게임 A · App Store \*\*1건 · \$4\.99\*\* \(수수료 뒤 \$3\.49\) · 12-20\n\n/);
  assert.match(second, /📚 책 판매\*\* · 12월 2권 · \$3\n- 새로 확인된 판매 없음/);
  assert.match(second, /💎 인앱결제\*\* · 12월 1건 · 3,300원\n- 새로 확인된 결제 없음/);
  assert.match(second, /- 게임 A · AdMob \*\*500원\*\* · 12-24/);
  assert.match(second, /- ⚠️ Google Play 최근 수집 실패 · 12-23 파일 기준/);
  assert.doesNotMatch(second, /환불|첫 보고/);
  assert.doesNotMatch(first + second, /앱인토스/, "수집을 끝낸 앱인토스는 자료도 상태도 싣지 않는다");

  // 같은 날 다시 실행하면 어제와 비교하고, 이미 보낸 메시지를 고친다.
  const sent = await text("2026-12-25");
  await prisma.notificationDelivery.updateMany({ where: { eventId: sent.id }, data: { status: "SENT", providerMessageId: "qa-message", sentAt: secondAt } });
  await sendRevenueReport(new Date("2026-12-25T00:05:00Z"));
  assert.equal(await body("2026-12-25"), second);
  assert.equal((await prisma.notificationDelivery.findFirstOrThrow({ where: { eventId: sent.id } })).status, "SENT", "내용이 같으면 다시 보내지 않는다");
  await play("2026-12-25T00:06:00Z", [coin, { ...coin, day: "2026-12-22", amount: "1100" }]);
  await sendRevenueReport(new Date("2026-12-25T00:10:00Z"));
  assert.match(await body("2026-12-25"), /- 게임 A · Google Play \*\*1건 · 1,100원\*\* · 12-22/);
  const edited = await prisma.notificationDelivery.findFirstOrThrow({ where: { eventId: sent.id } });
  assert.deepEqual([edited.status, edited.providerMessageId], ["PENDING", "qa-message"]);

  // 수집 현황: 지난 보고서의 상태는 나중 수집으로 바뀌지 않는다.
  const state = async (day: string) => (await metricSourceInventory(day, prisma, new Date("2026-12-25T03:00:00Z"))).find((row) => row.source === "play-sales" && row.appId === app.id)!;
  assert.equal((await state("2026-12-22")).state, "needs_input");
  assert.deepEqual([(await state("2026-12-24")).state, (await state("2026-12-24")).dataThrough], ["observed", "2026-12-22"]);

  // 읽던 계정이 권한을 잃으면 지난 판매는 합계에 남기고, 볼 수 없는 계정의 옛 날짜를 갱신일로 적지 않는다.
  await play("2026-12-25T23:00:00Z", [], "needs_input");
  await sendRevenueReport(new Date("2026-12-26T00:00:00Z"));
  const third = await body("2026-12-26");
  assert.match(third, /💎 인앱결제\*\* · 12월 2건 · 4,400원/);
  assert.match(third, /- ⚠️ Google Play 계정 1개는 판매 자료를 볼 권한 없음/);
  assert.match(third, /- Google Play 나머지 계정 1개는 12월 판매 파일 없음/);
  assert.doesNotMatch(third, /Google Play 12월 파일 12-23|환불/);
  console.log(JSON.stringify({ ok: true, provisionalNotDoubled: "passed", lateSaleOnce: "passed", failedSourceKeepsSales: "passed", rerunEditsMessage: "passed", inventoryStable: "passed", lostAccessKeepsSales: "passed" }));
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
