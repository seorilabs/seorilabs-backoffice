import { activeGa4ConfigSelect } from "@/lib/ga4/config";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { enqueueVaultWrite } from "@/lib/vault/write-core";
import { escapeHtml as esc } from "@/lib/format/html";
import { resolveGa4Target } from "@/lib/ga4/datasets";
import {
  dbDay,
  lastElapsedMetricDay,
  metricDayOf,
  toDbDay,
} from "@/lib/analytics/metric-day";
import { engagementRate, platformSegments } from "@/lib/ga4/metric-shapes";
import { visibleAppWhere } from "@/lib/domain/app-visibility";
import { notificationDestinations } from "@/lib/notifications/destinations";
import { htmlToMessage } from "@/lib/notifications/format";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { reconcileMetricAnomalies } from "@/lib/analytics/anomalies";
import { pct } from "@/lib/format/units";
import { EMBED_COLOR } from "@/lib/notifications/style";

// 일별 지표 보고서: 앱별 상세 노트를 Obsidian(프로젝트/지표)에 큐잉하고, 전체 요약을
// Slack로 발송. BigQuery를 직접 치지 않고 저장된 GA4 스냅샷(AppMetricDaily)만 읽는다.
// vault-writer 가 파일명 앞에 처리일(KST)을 붙이므로 title 에는 날짜를 넣지 않는다.

const REPORT_FOLDER = "프로젝트/지표";
const RECENT_DAYS = 14;

export interface MetricRow {
  date: Date;
  dau: number;
  newUsers: number;
  d1Pct: number | null;
  d3Pct: number | null;
  d7Pct: number | null;
  engagedUsers: number;
  avgEngageSec: number | null;
  adEventUsers: number;
  adImpressions: number;
  adCtaUsers: number;
  adCtaImpressions: number;
  adCompletedUsers: number;
  adCompletions: number;
  networkAdUsers: number;
  networkAdImpressions: number;
  dauAndroid: number;
  dauIos: number;
  dauWeb: number;
}

export interface ReportResult {
  refDate: string; // GA4 기준일(D-1)
  apps: number; // 보고서 생성된 앱 수
  enqueued: number; // Obsidian 쓰기 큐 건수
  notificationsQueued: number;
  skipped: string[]; // 스냅샷 없어 제외된 앱 slug
}

const numOrDash = (v: number | null): string => (v == null ? "—" : String(v));

/** 앱별 상세 보고서 마크다운. rowsDesc 는 최신순(내림차순). */
export function buildAppReportMd(
  displayName: string,
  rowsDesc: MetricRow[],
  generatedOn: string,
): string {
  const latest = rowsDesc[0];
  const day = (d: Date): string => dbDay(d);
  const lines = [
    `# ${displayName} 지표`,
    "",
    `> 기준일 ${day(latest.date)} (D-1 확정) · 생성 ${generatedOn}`,
    "",
    `## 핵심 지표 (${day(latest.date)})`,
    `- DAU ${latest.dau}`,
    `- 신규(first_visit) ${latest.newUsers}`,
    `- D1 잔존율 ${pct(latest.d1Pct)} · D3 ${pct(latest.d3Pct)} · D7 ${pct(latest.d7Pct)}`,
    `- 활성사용자 ${latest.engagedUsers}명 · 참여율 ${pct(engagementRate(latest.engagedUsers, latest.dau))} · 평균 ${numOrDash(latest.avgEngageSec)}초`,
    `- 플랫폼 Android ${latest.dauAndroid} · iOS ${latest.dauIos} · Web ${latest.dauWeb}`,
    `- 광고 CTA 노출 ${latest.adCtaImpressions} · 고유 ${latest.adCtaUsers}명`,
    `- 광고 완료 ${latest.adCompletions} · 고유 ${latest.adCompletedUsers}명`,
    `- 실제 광고 노출 ${latest.networkAdImpressions} · 고유 ${latest.networkAdUsers}명`,
    "",
    `## 최근 ${rowsDesc.length}일 추이`,
    `| 날짜 | DAU | 신규 | D1 | D7 | CTA 노출 | 광고 완료 | 실제 노출 |`,
    `| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |`,
    ...rowsDesc.map(
      (r) =>
        `| ${day(r.date)} | ${r.dau} | ${r.newUsers} | ${pct(r.d1Pct)} | ${pct(r.d7Pct)} | ${r.adCtaImpressions} | ${r.adCompletions} | ${r.networkAdImpressions} |`,
    ),
    "",
  ];
  return lines.join("\n");
}

/** Slack 변환 전 요약 한 줄(제한된 HTML). 활성사용자·참여율·플랫폼 반영. */
/**
 * GA4 한 줄(HTML). 앱마다 최신 행을 쓰는데 export 도착이 앱마다 달라 refDate 보다 오래된
 * 행이 섞인다. 메시지 머리말은 refDate 하나를 내걸므로, 다른 날짜 값이 같은 날인 것처럼
 * 읽히지 않도록 그 행의 기준일을 함께 표기한다.
 */
export function summaryLine(
  displayName: string,
  latest: MetricRow,
  refDate?: string,
): string {
  const rate = engagementRate(latest.engagedUsers, latest.dau);
  const plat = platformSegments(latest.dauAndroid, latest.dauIos, latest.dauWeb)
    .segs.map((s) => `${s.label} ${s.value}`)
    .join("/");
  const day = dbDay(latest.date);
  const stale = refDate !== undefined && day !== refDate ? ` · ⏳${esc(day)}` : "";
  return (
    `<b>${esc(displayName)}</b> DAU ${latest.dau} · 활성 ${latest.engagedUsers}(${pct(rate)}) · D7 ${pct(latest.d7Pct)} · CTA ${latest.adCtaImpressions} · 완료 ${latest.adCompletions} · 실제노출 ${latest.networkAdImpressions}` +
    (plat ? ` · ${plat}` : "") +
    stale
  );
}

/**
 * GA4 합계. **기준일 스냅샷이 있는 앱만** 센다.
 * 앱마다 export 도착이 달라 최신 행 날짜가 제각각인데 그 값을 모두 더하면 합계가 부풀고
 * 종합 보고서(기준일 일치 행만 합산)와 어긋난다. 몇 개를 셌는지 함께 적어 차이를 설명한다.
 * 분모(targetApps)는 GA4 대상 전체다 — 수집이 한 번도 없는 앱을 분모에서 빼면 누락이 숨는다.
 */
export function ga4TotalLine(
  latestRows: readonly MetricRow[],
  refDate: string,
  targetApps: number,
): string {
  const onRef = latestRows.filter((row) => dbDay(row.date) === refDate);
  const sum = (pick: (row: MetricRow) => number): number =>
    onRef.reduce((total, row) => total + pick(row), 0);
  const dau = sum((row) => row.dau);
  const engaged = sum((row) => row.engagedUsers);
  const parts = [`DAU ${dau}`, `활성 ${engaged}(${pct(engagementRate(engaged, dau))})`];
  // 광고 지표는 대부분 0 이라 값이 있을 때만 붙인다.
  const ctaImpressions = sum((row) => row.adCtaImpressions);
  const completions = sum((row) => row.adCompletions);
  const networkAdImpressions = sum((row) => row.networkAdImpressions);
  if (ctaImpressions > 0 || completions > 0 || networkAdImpressions > 0) {
    parts.push(
      `CTA ${ctaImpressions}`,
      `완료 ${completions}`,
      `실제노출 ${networkAdImpressions}`,
    );
  }
  const plat = platformSegments(
    sum((row) => row.dauAndroid),
    sum((row) => row.dauIos),
    sum((row) => row.dauWeb),
  ).segs.map((seg) => `${seg.label} ${seg.value}`).join("/");
  if (plat) parts.push(plat);
  return `<b>합계</b> ${parts.join(" · ")} (기준일 ${onRef.length}/${targetApps} 앱)`;
}

/** Slack 변환 전 리포트 메시지 본문(제한된 HTML). */
export function buildReportMessage({
  refDate,
  ga4Lines,
  link,
}: {
  refDate: string;
  ga4Lines: string[];
  /** 백오피스 링크(AUTH_URL). 비어 있으면 푸터를 생략한다. */
  link: string;
}): string {
  const lines = [`📊 <b>앱 지표 리포트</b> (기준 ${esc(refDate)}, D-1)`, "", "📈 <b>GA4</b>", ...ga4Lines];
  return lines.join("\n") + (link ? `\n\n🔗 ${esc(link)}/analytics` : "");
}

export async function sendMetricsReport(now: Date): Promise<ReportResult> {
  const end = lastElapsedMetricDay(now);
  const generatedOn = metricDayOf(now);

  const apps = await prisma.app.findMany({
    where: visibleAppWhere,
    orderBy: { displayName: "asc" },
    select: {
      id: true,
      slug: true,
      displayName: true,
      firebaseProject: true,
      ga4Dataset: true, configRevisions: activeGa4ConfigSelect,
    },
  });
  const targets = apps.filter((a) => resolveGa4Target(a));

  const result: ReportResult = {
    refDate: end,
    apps: 0,
    enqueued: 0,
    notificationsQueued: 0,
    skipped: [],
  };
  const summary: string[] = [];
  // 합계는 기준일 행만 센다. 그 판정을 위해 앱별 최신 행을 모아 둔다.
  const latestRows: MetricRow[] = [];

  for (const app of targets) {
    // 기준일까지만 본다. 상한이 없으면 기준일 이후 행(백필·재집계)이 "최신"이 되어
    // 같은 날짜를 보는 하이라이트 리포트와 다른 수치가 나간다 — 두 채널이 같은 기준일을
    // 내걸고 다른 숫자를 적는 것이 "metric-daily 131 vs 종합 보고서 34"의 한 갈래였다.
    const rows = (await prisma.appMetricDaily.findMany({
      where: { appId: app.id, date: { lte: toDbDay(end) } },
      orderBy: { date: "desc" },
      take: RECENT_DAYS,
    })) as MetricRow[];
    if (rows.length === 0) {
      result.skipped.push(app.slug);
      continue;
    }
    const md = buildAppReportMd(app.displayName, rows, generatedOn);
    await enqueueVaultWrite({
      folder: REPORT_FOLDER,
      title: `${app.displayName} 지표`,
      content: md,
      source: "analytics",
    });
    result.enqueued++;
    result.apps++;
    latestRows.push(rows[0]);
    summary.push(summaryLine(app.displayName, rows[0], result.refDate));
    await reconcileMetricAnomalies({
      appId: app.id,
      appSlug: app.slug,
      displayName: app.displayName,
      rowsDesc: rows,
    });
  }

  if (summary.length > 0) {
    // 분모는 GA4 대상 전체다. 줄이 실린 앱만 세면 한 번도 수집되지 않은 앱이 사라져
    // "완전 수집"처럼 보인다.
    summary.push(ga4TotalLine(latestRows, result.refDate, targets.length));
    if (result.skipped.length > 0) {
      summary.push(`⚠️ 수집 없음: ${result.skipped.map((slug) => esc(slug)).join(", ")}`);
    }
  }

  if (summary.length > 0) {
    const reportHtml = buildReportMessage({
      refDate: result.refDate,
      ga4Lines: summary,
      link: env.optional("AUTH_URL").trim(),
    });
    const destinations = notificationDestinations(["metric-insights"]);
    await enqueueNotification({
      dedupeKey: `metrics:daily:${result.refDate}`,
      kind: "DAILY_METRICS",
      payload: {
        text: htmlToMessage(reportHtml),
        embed: { color: EMBED_COLOR.INFO },
      },
      destinations,
    });
    result.notificationsQueued = destinations.length;
  }

  return result;
}
