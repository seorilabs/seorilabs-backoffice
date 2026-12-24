import assert from "node:assert/strict";
import { prisma } from "@/lib/prisma";
import { prepareDailyReport, publishDailyReport, correctDailyReport } from "@/lib/report/daily-publication";
import { getOrgReport } from "@/lib/core/org-report";
import { serializeMovement } from "@/lib/core/org-report-schema";
import { evaluateMovement } from "@/lib/core/metric-highlights";
import { toDbDay, metricDayWindow } from "@/lib/analytics/metric-day";
import { dailyReportCsv } from "@/lib/report/daily-csv";
import { reportDecision } from "@/lib/notifications/report-policy";

// 실제 account·provider를 사용하지 않는다. 실행 경계가 만든 격리 DB에서만 수행한다.
async function main() {
  const database = new URL(process.env.DATABASE_URL ?? "");
  assert.ok(["127.0.0.1", "localhost"].includes(database.hostname) && /qa|test/.test(database.pathname), "격리 QA DB가 필요합니다.");
  const date = "2026-08-31", id = "qa-unified-daily-report";
  assert.equal(await prisma.orgReportPreparation.count({ where: { date: { in: [toDbDay(date), toDbDay("2026-09-01")] } } }), 0, "새 격리 DB를 사용하세요. 기존 자료를 지우지 않습니다.");
  const app = await prisma.app.create({ data: { id, slug: id, displayName: "=QA 고정 입력", repoFullName: `qa/${id}`, repoId: 990000123n, type: "APP", engine: "RN", marketTargets: ["web"], firebaseProject: id, ga4Dataset: "analytics_990000123" } });
  const days = metricDayWindow(date, 8);
  for (const [index, day] of days.entries()) {
    await prisma.appMetricDaily.create({ data: { appId: app.id, date: toDbDay(day), dau: 10 + index, newUsers: 3, dauWeb: 10 + index } });
    await prisma.metricCollectionLedger.create({ data: { source: "ga4", appId: app.id, day: toDbDay(day), state: "observed", sealed: true, observedAt: new Date("2026-09-01T01:40:00Z"), observations: 2 } });
  }
  await assert.rejects(prepareDailyReport(new Date("2026-09-01T01:44:59.999Z")), /REPORT_BEFORE_CUTOFF/);
  await assert.rejects(publishDailyReport(new Date("2026-09-01T01:59:59.999Z")), /REPORT_BEFORE_PUBLICATION/);
  const cost = (total: number) => ({ month: "2026-09", summaryLines: ["격리 비용 근거"], warnings: [], figures: { github: null, gcp: { total, currency: "USD" }, llm: null, stability: null } });
  await prisma.sourceCollectionRun.createMany({ data: [
    { source: "finance-costs", target: "2026-09", status: "partial", completedAt: new Date("2026-09-01T01:40:00Z"), coverage: cost(1) },
    { source: "finance-costs", target: "2026-09", status: "partial", completedAt: new Date("2026-09-01T01:46:00Z"), coverage: cost(999) },
  ] });
  const prepared = await prepareDailyReport(new Date("2026-09-01T01:45:00Z"));
  assert.equal(prepared.reused, false);
  await prisma.appMetricDaily.update({ where: { appId_date: { appId: app.id, date: toDbDay(date) } }, data: { dau: 999, dauWeb: 999 } });
  const duplicatePreparation = await prepareDailyReport(new Date("2026-09-01T01:50:00Z"));
  assert.equal(duplicatePreparation.reused, true);
  const published = await Promise.all([publishDailyReport(new Date("2026-09-01T02:00:00Z")), publishDailyReport(new Date("2026-09-01T02:00:00Z"))]);
  assert.deepEqual(published.map((result) => result.version), [1, 1]);
  const original = await getOrgReport(date, new Date(), 1);
  assert.equal(original?.doc.summary.ga4.dau, 17);
  assert.equal(original?.doc.costs?.figures.gcp?.total, 1, "컷오프 뒤의 비용은 발행본에 들어가지 않는다");
  assert.equal(original?.doc.edition?.trend.at(-1)?.ga4Dau, 17);
  assert.equal(original?.doc.edition?.frozenAt, "2026-09-01T01:45:00.000Z");
  const initialEvent = await prisma.notificationEvent.findUniqueOrThrow({ where: { dedupeKey: original!.doc.published!.dedupeKey } });
  const initialPayload = initialEvent.payload as { text: string; attachment?: { base64?: string } };
  assert.match(initialPayload.text, /v1/);
  assert.ok(reportDecision({ kind: initialEvent.kind, dedupeKey: initialEvent.dedupeKey, payload: initialPayload }).send);
  assert.ok(initialPayload.attachment?.base64, "준비 단계에서 만든 그림을 같은 버전과 발행해야 합니다.");
  assert.equal(await prisma.notificationEvent.count({ where: { deliveries: { some: { destinationKey: "app-ops" } } } }), 0, "11시 지표 발행은 재무 메시지를 만들지 않는다");
  await prisma.notificationDelivery.updateMany({ where: { eventId: initialEvent.id }, data: { status: "SENT", providerMessageId: "qa-provider-message", sentAt: new Date() } });
  const correction = await correctDailyReport(new Date("2026-09-01T02:15:00Z"), date);
  assert.equal(correction.version, 2);
  assert.equal((await getOrgReport(date, new Date(), 1))?.doc.summary.ga4.dau, 17);
  const corrected = await getOrgReport(date, new Date(), 2);
  assert.equal(corrected?.doc.summary.ga4.dau, 999);
  assert.equal(corrected?.doc.edition?.trend.at(-1)?.ga4Dau, 999);
  const delivery = await prisma.notificationDelivery.findFirstOrThrow({ where: { eventId: initialEvent.id } });
  assert.equal(delivery.status, "PENDING");
  assert.equal(delivery.providerMessageId, "qa-provider-message");
  assert.equal(await prisma.notificationEvent.count({ where: { dedupeKey: initialEvent.dedupeKey } }), 1);
  assert.equal((await correctDailyReport(new Date("2026-09-01T02:16:00Z"), date)).action, "none");
  // 앱인토스 수집을 끝내기 전에 발행한 보고서. 다시 계산해도 정정으로 다시 보내지 않는다.
  const ended = structuredClone(corrected!.doc);
  ended.summary.console = { iaaKrw: 1200, iaaPrevKrw: 1000, iapTrxKrw: 300, iapSettlementKrw: 210, payingUsers: 1, listings: 1 };
  ended.consoleMeta = { refDate: date, lagDays: 0, listings: 1, onRefDate: 1, missing: [] };
  ended.referrers = [{ dimension: "검색", rate: 1 }];
  ended.apps.find((row) => row.slug === id)!.listings.push({ miniAppId: 1, label: null, date, lagDays: 0, dau: 30, newUsers: 2, iaaKrw: 1200, iapTrxKrw: 300, payingUsers: 1 });
  ended.movements.push(serializeMovement(evaluateMovement({ label: "=QA 고정 입력", metricKey: "console_dau", latest: 30, baseline: 10, date })));
  Object.assign(ended.edition!.trend.at(-1)!, { consoleDau: 30, consoleIaaKrw: 1200, consoleIapTrxKrw: 300 });
  ended.edition!.sources.push({ ...ended.edition!.sources[0], source: "ait_console", reportType: "이용자·광고·결제", state: "failed" });
  await prisma.orgReportDaily.update({ where: { date: toDbDay(date) }, data: { report: JSON.parse(JSON.stringify(ended)) } });
  assert.equal((await getOrgReport(date))?.doc.summary.console.iaaKrw, 1200, "앱인토스 값이 있는 발행본을 읽을 수 있어야 합니다.");
  assert.equal((await correctDailyReport(new Date("2026-09-01T02:16:10Z"), date)).action, "none", "앱인토스 수집 종료는 정정 사유가 아닙니다.");
  const csv = dailyReportCsv(corrected!.doc, 2);
  assert.ok(csv.includes("999"));
  assert.ok(csv.includes("'=QA 고정 입력"), "CSV의 앱 이름을 수식으로 실행하면 안 됩니다.");
  await prisma.appMetricDaily.update({ where: { appId_date: { appId: app.id, date: toDbDay("2026-08-30") } }, data: { cohortUsers: 10, d1Users: 2, d1Pct: 20 } });
  const maturity = await correctDailyReport(new Date("2026-09-01T02:16:30Z"), date);
  assert.equal(maturity.action, "corrected", "성숙한 코호트의 새 관측도 새 버전에 보존합니다.");
  const matured = (await getOrgReport(date))!.doc;
  assert.ok(matured.edition?.changes.some((row) => row.label.includes("코호트")));
  assert.ok(!matured.edition?.changes.some((row) => row.label.includes("토스")));
  assert.equal(matured.summary.console.iaaKrw, 1200, "GA4 정정은 발행 당시 앱인토스 값을 지우지 않습니다.");
  assert.equal(matured.edition?.trend.at(-1)?.consoleDau, 30);
  await prisma.metricCollectionLedger.updateMany({ where: { appId: app.id, day: toDbDay(date), source: "ga4" }, data: { state: "not_landed", sealed: false } });
  await correctDailyReport(new Date("2026-09-01T02:17:00Z"), date);
  const missing = await getOrgReport(date);
  assert.equal(missing?.doc.summary.ga4.apps, 0);
  assert.equal(missing?.doc.edition?.trend.at(-1)?.ga4Dau, null);
  assert.equal(missing?.doc.apps.find((row) => row.slug === id)?.ga4, null);
  const fallback = await publishDailyReport(new Date("2026-09-02T02:00:00Z"));
  assert.equal(fallback.version, 1);
  const fallbackDoc = await getOrgReport("2026-09-01", new Date(), 1);
  assert.equal(fallbackDoc?.doc.summary.ga4.apps, 0);
  const legacyDate = "2026-08-29";
  const legacyDoc = { ...original!.doc, refDate: legacyDate };
  delete legacyDoc.edition;
  await prisma.orgReportDaily.create({ data: { date: toDbDay(legacyDate), version: 1, schemaVersion: 1, report: JSON.parse(JSON.stringify(legacyDoc)) } });
  await assert.rejects(publishDailyReport(new Date("2026-09-02T02:00:00Z"), legacyDate), /REPORT_ALREADY_PUBLISHED/);
  assert.equal((await correctDailyReport(new Date("2026-09-02T02:00:00Z"), legacyDate)).action, "none");
  console.log(JSON.stringify({ ok: true, preparationId: prepared.preparationId, cutoff: "passed", duplicate: "passed", lateInput: "passed", immutableVersion: "passed", correctionAndMessageReuse: "passed", missingIsNotZero: "passed", csv: "passed", endedConsoleKept: "passed", preparationFallback: "passed" }));
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
