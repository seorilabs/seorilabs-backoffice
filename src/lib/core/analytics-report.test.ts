import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  buildAppReportMd,
  buildReportMessage,
  ga4TotalLine,
  summaryLine,
  type MetricRow,
} from "@/lib/core/analytics-report";

function row(date: string, over: Partial<MetricRow> = {}): MetricRow {
  return {
    date: new Date(`${date}T00:00:00.000Z`),
    dau: 100,
    newUsers: 10,
    d1Pct: 40,
    d3Pct: 20,
    d7Pct: 10,
    engagedUsers: 50,
    avgEngageSec: 120,
    adEventUsers: 20,
    adImpressions: 45,
    adCtaUsers: 8,
    adCtaImpressions: 30,
    adCompletedUsers: 4,
    adCompletions: 5,
    networkAdUsers: 3,
    networkAdImpressions: 4,
    dauAndroid: 70,
    dauIos: 30,
    dauWeb: 0,
    ...over,
  };
}

test("buildAppReportMd: 제목/기준일/추이표 포함, null 은 대시(—)", () => {
  const md = buildAppReportMd(
    "Happy Farm",
    [row("2026-07-04", { d7Pct: null, avgEngageSec: null }), row("2026-07-03")],
    "2026-07-05",
  );
  assert.match(md, /# Happy Farm 지표/);
  assert.match(md, /기준일 2026-07-04/);
  assert.match(md, /· D7 —/); // null → —
  assert.match(md, /평균 —초/);
  assert.match(md, /\| 2026-07-04 \|/); // 추이 표 행
  assert.match(md, /최근 2일 추이/);
  // engagement → 활성사용자 라벨 변경 + 참여율/플랫폼 노출 회귀 잠금
  assert.match(md, /활성사용자 /);
  assert.match(md, /참여율 /);
  assert.match(md, /플랫폼 Android /);
  assert.match(md, /광고 CTA 노출 30 · 고유 8명/);
  assert.match(md, /광고 완료 5 · 고유 4명/);
  assert.match(md, /실제 광고 노출 4 · 고유 3명/);
  assert.doesNotMatch(md, /- 광고 노출 45/);
  assert.doesNotMatch(md, /- engagement /); // 핵심 지표 줄이 옛 라벨로 회귀 방지
});

test("summaryLine: 앱명 볼드 + 핵심 수치, null D7 은 대시, 활성/플랫폼 반영", () => {
  const s = summaryLine("Lucid Chess", row("2026-07-04", { dau: 77, d7Pct: null }));
  assert.match(s, /<b>Lucid Chess<\/b>/);
  assert.match(s, /DAU 77/);
  assert.match(s, /D7 —/);
  assert.match(s, /활성 50/); // engagedUsers
  assert.match(s, /CTA 30 · 완료 5 · 실제노출 4/);
  assert.match(s, /Android 70/); // 플랫폼 반영
});

// 앱마다 GA4 export 도착이 달라 최신 행 날짜가 제각각인데, 메시지 머리말은 refDate 하나를
// 내건다. 오래된 행을 그대로 실으면 그 값이 기준일 수치로 읽힌다.
test("summaryLine: 기준일과 다른 날짜의 행은 그 날짜를 함께 표기한다", () => {
  const refDate = "2026-09-12";
  const onRef = summaryLine("Lucid Chess", row(refDate, { dau: 11 }), refDate);
  assert.doesNotMatch(onRef, /⏳/, "기준일과 같은 날은 표기하지 않는다");

  const stale = summaryLine("Slotmachine", row("2026-09-05", { dau: 3 }), refDate);
  assert.match(stale, /⏳2026-09-05/, "오래된 행은 그 행의 기준일을 드러낸다");
  assert.match(stale, /DAU 3/);

  // refDate 를 주지 않는 호출부는 기존 동작을 유지한다.
  assert.doesNotMatch(summaryLine("Slotmachine", row("2026-09-05", { dau: 3 })), /⏳/);
});

test("buildReportMessage: 앱 줄과 링크를 싣고, 링크가 없으면 푸터를 생략한다", () => {
  const ga4Lines = [summaryLine("Lucid Chess", row("2026-08-15", { dau: 512 }))];
  const linked = buildReportMessage({ refDate: "2026-08-15", ga4Lines, link: "https://backoffice.example" });
  assert.ok(linked.includes("📈 <b>GA4</b>") && linked.includes(ga4Lines[0]));
  assert.match(linked, /🔗 https:\/\/backoffice\.example\/analytics$/);
  assert.doesNotMatch(buildReportMessage({ refDate: "2026-08-15", ga4Lines, link: "" }), /🔗/);
});

// ── GA4 섹션 합계 ───────────────────────────────────────────────────────
// 앱마다 export 도착이 달라 최신 행 날짜가 제각각이다. 그 값을 모두 더하면 합계가 부풀고
// 종합 보고서(기준일 일치 행만 합산)와 어긋난다. 실측으로 metric-daily 124 vs 보고서 30.
test("GA4 합계는 기준일 스냅샷이 있는 앱만 센다", () => {
  const REF = "2026-09-12";
  const line = ga4TotalLine(
    [
      row(REF, { dau: 14, engagedUsers: 11, dauAndroid: 6, dauIos: 4, dauWeb: 4 }),
      row(REF, { dau: 11, engagedUsers: 5, dauAndroid: 0, dauIos: 3, dauWeb: 8 }),
      // 하루 늦게 도착한 최대 앱. 줄에는 실리지만 합계에는 들어가지 않는다.
      row("2026-09-11", { dau: 86, engagedUsers: 69, dauAndroid: 30, dauIos: 51, dauWeb: 5 }),
    ],
    REF,
    3,
  );
  assert.match(line, /DAU 25/, "86 을 더하면 안 된다");
  // 퍼센트는 소수 1자리로 통일한다. 정수로 접으면 64.4 와 63.6 이 같은 값으로 보인다.
  assert.match(line, /활성 16\(64\.0%\)/);
  assert.match(line, /\(기준일 2\/3 앱\)/);
  assert.doesNotMatch(line, /111|DAU 86/);
});

test("GA4 합계는 광고 지표가 전부 0 이면 그 항목을 적지 않는다", () => {
  const REF = "2026-09-12";
  const zeroAds = { adCtaImpressions: 0, adCompletions: 0, networkAdImpressions: 0 };
  assert.doesNotMatch(ga4TotalLine([row(REF, zeroAds)], REF, 1), /CTA/);
  assert.match(ga4TotalLine([row(REF)], REF, 1), /CTA 30 · 완료 5 · 실제노출 4/);
});

test("GA4 합계는 기준일 행이 하나도 없으면 0 과 0/N 을 정직하게 적는다", () => {
  const line = ga4TotalLine([row("2026-09-01"), row("2026-09-05")], "2026-09-12", 2);
  assert.match(line, /DAU 0/);
  assert.match(line, /\(기준일 0\/2 앱\)/);
  // dau 0 이면 비율은 계산할 수 없다.
  assert.match(line, /활성 0\(—\)/);
});

// 수집이 한 번도 없는 앱을 분모에서 빼면 "완전 수집"처럼 보인다.
test("GA4 합계 분모는 대상 전체이고 미수집 앱은 따로 드러난다", () => {
  const source = readFileSync(
    join(process.cwd(), "src/lib/core/analytics-report.ts"),
    "utf8",
  );
  assert.match(source, /ga4TotalLine\(latestRows, result\.refDate, targets\.length\)/u);
  assert.doesNotMatch(source, /ga4TotalLine\([^)]*summary\.length\)/u);
  assert.match(source, /수집 없음: \$\{result\.skipped/u);
  assert.match(source, /latestRows\.push\(rows\[0\]\)/u);
});

test("GA4 합계는 수집 이력이 없는 앱도 분모에 센다", () => {
  const REF = "2026-09-12";
  // 대상 3개 중 행이 있는 앱은 2개, 그중 기준일 행은 1개.
  const line = ga4TotalLine([row(REF, { dau: 5 }), row("2026-09-01", { dau: 40 })], REF, 3);
  assert.match(line, /DAU 5/);
  assert.match(line, /\(기준일 1\/3 앱\)/, "수집 이력 없는 앱이 분모에서 빠지면 안 된다");
});

// ── 두 채널이 같은 기준일을 내걸면 같은 범위를 봐야 한다 ────────────────────
// 하이라이트는 date <= refDate 로 읽는데 metric-daily 는 상한이 없었다. 기준일 이후
// 행(백필·재집계)이 "최신"이 되면 같은 날짜에 다른 수치가 나간다.
test("소스 계약: metric-daily 조회는 기준일 상한을 건다", () => {
  const source = readFileSync(
    join(process.cwd(), "src/lib/core/analytics-report.ts"),
    "utf8",
  );
  assert.match(source, /where: \{ appId: app\.id, date: \{ lte: toDbDay\(end\) \} \}/u);
  // 상한 없는 조회가 남아 있으면 같은 결함이 되살아난다.
  assert.doesNotMatch(source, /where: \{ appId: app\.id \},/u);
});
