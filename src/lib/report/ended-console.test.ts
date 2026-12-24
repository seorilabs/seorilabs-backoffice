import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AIT_METRICS_ENDED_LABEL } from "@/lib/analytics/ait-apps";
import { AppBreakdownTable, RevenueCostSection, SummaryCards } from "@/components/report/OrgReportSections";
import { evaluateMovement, type HighlightData } from "@/lib/core/metric-highlights";
import { assembleOrgReportDocument } from "@/lib/core/org-report";
import { parseOrgReportDocument, type OrgReportDocument } from "@/lib/core/org-report-schema";
import { dailyEditionSchema } from "./daily-contract";
import { renderDailyEdition, reportConclusions, reportCorrectionDiff, sameReportFacts } from "./daily-presentation";
import { keepConsoleFacts } from "./ended-console";

const REF = "2026-12-23";
const app = { id: "a1", slug: "game-a", displayName: "게임 A", type: "GAME" as const };
const source = (name: string, state: string) => ({ appId: app.id, appName: app.displayName, slug: app.slug, source: name, reportType: "이용자", account: null, credentialId: null, state, reason: "검증", remedy: "없음", dataThrough: REF, runId: null, configRevision: null });

/** 지금 코드가 계산하는 문서. 앱인토스 칸은 형식만 있고 비어 있다. */
function computed(dau = 60, movements: HighlightData["movements"] = []): OrgReportDocument {
  const row = (date: string, value: number) => ({ date: new Date(`${date}T00:00:00Z`), dau: value, newUsers: 1, d1Pct: null, adCompletions: 0, engagedUsers: 0, dauAndroid: value, dauIos: 0, dauWeb: 0 });
  const data: HighlightData = { refDate: REF, asOf: null, scopeApps: [app], ga4Gaps: [], totals: { ga4Dau: { latest: dau, previous: 50, apps: 1 } },
    movements: [evaluateMovement({ label: app.displayName, metricKey: "ga4_dau", latest: dau, baseline: 40, date: REF }), ...movements], ga4Series: [{ app, rowsDesc: [row(REF, dau), row("2026-12-22", 50)] }] };
  const doc = assembleOrgReportDocument({ data, narrative: null, costs: null, origin: "published", generatedAt: new Date(`${REF}T02:00:00Z`) });
  const at = `${REF}T02:00:00.000Z`;
  doc.edition = dailyEditionSchema.parse({ cutoffAt: at, dueAt: at, frozenAt: at, inputHash: "hash", sources: [source("ga4", "observed"), source("admob", "observed")], cohorts: [], providerMetrics: [], context: [], changes: [], conclusions: [], actions: [],
    trend: [{ date: REF, ga4Dau: dau, ga4NewUsers: 1, adCompletions: 0, dauAndroid: dau, dauIos: 0, dauWeb: 0, consoleDau: null, consoleIaaKrw: null, consoleIapTrxKrw: null }] });
  return doc;
}

/** 수집을 끝내기 전에 발행해 DB에 저장한 문서. 앱인토스 수집 상태가 원천 목록 가운데에 있다. */
function published(): OrgReportDocument {
  const doc = computed(60, [evaluateMovement({ label: app.displayName, metricKey: "console_dau", latest: 30, baseline: 10, date: REF })]);
  doc.summary.console = { iaaKrw: 200, iaaPrevKrw: 100, iapTrxKrw: 1_000, iapSettlementKrw: 700, payingUsers: 1, listings: 1 };
  Object.assign(doc.segments.game, { iaaKrw: 200, iapTrxKrw: 1_000 });
  doc.apps[0].listings = [{ miniAppId: 1, avgSessionSec: 90, label: null, date: REF, lagDays: 0, dau: 30, newUsers: 3, iaaKrw: 200, iapTrxKrw: 1_000, payingUsers: 1 }];
  doc.referrers = [{ dimension: "검색", rate: 1 }];
  doc.consoleMeta = { refDate: REF, lagDays: 0, listings: 1, onRefDate: 1, missing: [] };
  Object.assign(doc.edition!.trend[0], { consoleDau: 30, consoleIaaKrw: 200, consoleIapTrxKrw: 1_000 });
  doc.edition!.sources.splice(1, 0, dailyEditionSchema.shape.sources.parse([source("ait_console", "partial")])[0]);
  return parseOrgReportDocument(JSON.parse(JSON.stringify(doc)))!;
}

test("수집 종료 전 발행본은 다시 계산해도 정정 대상이 아니다", () => {
  const before = published();
  assert.equal(sameReportFacts(before, computed()), false, "앱인토스 값을 옮기지 않으면 최근 8일을 모두 다시 보낸다");
  const after = keepConsoleFacts(before, computed());
  assert.equal(sameReportFacts(before, after), true);
  assert.deepEqual(reportCorrectionDiff(before, after), []);
  assert.equal(sameReportFacts(after, keepConsoleFacts(after, computed())), true, "이튿날 밤 다시 계산해도 같다");
});

test("GA4가 바뀌면 정정하되 앱인토스 값은 발행 당시 그대로 둔다", () => {
  const before = published(), after = keepConsoleFacts(before, computed(80));
  assert.equal(sameReportFacts(before, after), false);
  assert.deepEqual(after.summary.console, before.summary.console);
  assert.deepEqual(after.apps[0].listings, before.apps[0].listings);
  const labels = reportCorrectionDiff(before, after).map((row) => row.label);
  assert.ok(labels.length > 0);
  assert.ok(labels.every((label) => !/토스|수익|거래|수집 상태|유입/.test(label)), labels.join(" · "));
});

test("새 보고서와 화면은 앱인토스를 싣지 않고 과거 발행본은 수집 종료를 밝힌다", () => {
  const screen = (doc: OrgReportDocument) => [SummaryCards, AppBreakdownTable, RevenueCostSection].map((section) => renderToStaticMarkup(createElement(section, { doc }))).join("");
  const fresh = parseOrgReportDocument(JSON.parse(JSON.stringify(computed())))!;
  assert.doesNotMatch([renderDailyEdition(fresh, 1), ...reportConclusions(fresh), screen(fresh)].join("\n"), /토스|콘솔/);
  assert.match(renderDailyEdition(published(), 1), /앱인토스/);
  assert.ok(screen(published()).includes(AIT_METRICS_ENDED_LABEL));
});
