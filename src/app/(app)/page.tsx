import { won } from "@/lib/format/units";
import { DailyEditionSummary, DailyEditionActions, DailyEditionSources, DailyEditionCohorts } from "@/components/report/DailyEditionSections";
import { ProviderMetrics } from "@/components/report/ProviderMetrics";
import { requirePlatformReadAccess } from "@/lib/platform/access";
import Link from "next/link";
import { OperationsOverview } from "@/components/insights/OperationsOverview";
import { toDbDay } from "@/lib/analytics/metric-day";
import { prisma } from "@/lib/prisma";
import { visibleAppWhere } from "@/lib/domain/app-visibility";
import { getOrgReport, buildOrgReportForDate, orgTrendSeries, type OrgTrendPoint } from "@/lib/core/org-report";
import { resolveReportRange } from "@/lib/report/params";
import { parseMetricDay } from "@/lib/analytics/metric-day";
import { hasConsole } from "@/lib/report/ended-console";
import { AIT_METRICS_ENDED_LABEL } from "@/lib/analytics/ait-apps";
import { ReportDatePicker } from "@/components/report/ReportDatePicker";
import { ReportLineChart } from "@/components/report/ReportLineChart";
import {
  AppBreakdownTable,
  HighlightSection,
  NarrativeBlock,
  Notice,
  Panel,
  ReferrerList,
  RevenueCostSection,
  SourceBadge,
  SplitBar,
  SummaryCards,
} from "@/components/report/OrgReportSections";

// 종합 현황. 날짜 하나의 발행 스냅샷(없으면 재계산)을 다각도로 펼치고,
// 선택일을 끝점으로 하는 추이는 항상 원본 시계열에서 그린다.

export const dynamic = "force-dynamic";

const TREND_DAYS = 28;

function maxOf(values: ReadonlyArray<number | null>): number {
  return Math.max(0, ...values.filter((value): value is number => value != null));
}

function TrendCharts({ trend }: { trend: OrgTrendPoint[] }) {
  const dates = trend.map((point) => point.date);
  const dau = trend.map((point) => point.ga4Dau);
  const newUsers = trend.map((point) => point.ga4NewUsers);
  // 자릿수가 크게 다르면 작은 계열이 바닥에 눌린다 — 차트를 나눈다(이중 y축 금지).
  const splitActivity = maxOf(dau) >= 10 * Math.max(1, maxOf(newUsers));
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      {splitActivity ? (
        <>
          <ReportLineChart
            title={`GA4 DAU 추이 (${TREND_DAYS}일)`}
            note="전 앱 합산 · 선택한 자료 기준 · 미수집 구간은 선을 끊음"
            dates={dates}
            series={[{ label: "DAU", varName: "--series-1", values: dau }]}
          />
          <ReportLineChart
            title={`신규 사용자 추이 (${TREND_DAYS}일)`}
            note="앱별 first_open·first_visit 합계"
            dates={dates}
            series={[{ label: "신규", varName: "--series-2", values: newUsers }]}
          />
        </>
      ) : (
        <ReportLineChart
          title={`GA4 활성 추이 (${TREND_DAYS}일)`}
          note="전 앱 합산 · 선택한 자료 기준 · 미수집 구간은 선을 끊음"
          dates={dates}
          series={[
            { label: "DAU", varName: "--series-1", values: dau },
            { label: "신규", varName: "--series-2", values: newUsers },
          ]}
        />
      )}
      {trend.some((point) => point.consoleIaaKrw != null || point.consoleIapTrxKrw != null) && <ReportLineChart
        title={`앱인토스 수익 추이 (${TREND_DAYS}일)`}
        note={`광고 추정수익 + 결제 거래액(원) · ${AIT_METRICS_ENDED_LABEL}`}
        dates={dates}
        format="krw"
        series={[
          { label: "광고", varName: "--series-1", values: trend.map((point) => point.consoleIaaKrw) },
          { label: "결제", varName: "--series-2", values: trend.map((point) => point.consoleIapTrxKrw) },
        ]}
      />}
    </div>
  );
}

export default async function OrgReportPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; version?: string; mode?: string }>;
}) {
  try { await requirePlatformReadAccess(); } catch { return <div className="p-6 text-sm">종합 지표를 조회할 권한이 없습니다. 앱 담당자에게 문의하세요.</div>; }
  const sp = await searchParams;
  const now = new Date();

  // 날짜 피커의 min/max 는 원본 데이터가 실제 존재하는 범위다(D-1 상한).
  const [ga4Range, consoleRange, reportRange] = await Promise.all([
    prisma.appMetricDaily.aggregate({
      where: { app: visibleAppWhere },
      _min: { date: true },
      _max: { date: true },
    }),
    prisma.appConsoleMetricDaily.aggregate({
      where: { app: visibleAppWhere },
      _min: { date: true },
      _max: { date: true },
    }),
    prisma.orgReportDaily.aggregate({ _min: { date: true }, _max: { date: true } }),
  ]);
  const requested = parseMetricDay(sp.date);
  const range = resolveReportRange({
    requested,
    bounds: [
      { min: ga4Range._min.date, max: ga4Range._max.date },
      { min: consoleRange._min.date, max: consoleRange._max.date },
      { min: reportRange._min.date, max: reportRange._max.date },
    ],
    now,
  });

  const header = (
    <>
      <h1 className="text-xl font-semibold">종합 현황</h1>
      <p className="mt-1 text-sm text-neutral-500">
        앱별 활성 합계는 중복 사용자와 개발·테스트 트래픽을 포함할 수 있습니다 · 선택한 기준일의 수집 상태와 운영 과제를 함께 확인합니다
      </p>
    </>
  );

  if (!range) {
    return (
      <div className="px-4 py-6 sm:p-8">
        {header}
        <div className="mt-6 rounded-lg border border-neutral-200 bg-white p-6 text-center text-sm text-neutral-500">
          아직 수집된 지표가 없습니다. GA4 수집(10:00 KST) 이후 채워집니다.
        </div>
        <div className="mt-5"><OperationsOverview /></div>
      </div>
    );
  }
  const { min: minDate, max: maxDate, selected, clamped } = range;

  const latest = sp.mode === "analysis" ? await buildOrgReportForDate(selected, { now }) : null;
  const view = sp.mode === "analysis" ? (latest ? { ...latest, source: "recomputed" as const, generatedAt: null } : null) : await getOrgReport(selected, now, sp.version ? Number(sp.version) : undefined);
  // 과거 발행본의 그림을 최신 원본으로 바꾸지 않는다. 구 발행본은 고정 그림 부재를 표시한다.
  const trend = view?.doc.edition?.trend ?? (view?.source === "recomputed" ? await orgTrendSeries(selected, TREND_DAYS) : null);

  const revisions = await prisma.orgReportRevision.findMany({ where: { date: toDbDay(selected) }, select: { version: true }, orderBy: { version: "desc" } });
  return (
    <div className="px-4 py-6 sm:p-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>{header}</div>
        <ReportDatePicker selected={selected} min={minDate} max={maxDate} />
      </div>

      <div className="mt-3 flex flex-wrap gap-2 text-xs" aria-label="보고서 수정 이력"><Link href={`/?date=${selected}`} aria-current={!sp.version ? "page" : undefined} className="text-blue-700">최신 발행본</Link><Link href={`/?date=${selected}&mode=analysis`} className="text-blue-700">최신 자료 분석</Link>{revisions.map((revision) => <Link key={revision.version} href={`/?date=${selected}&version=${revision.version}`} aria-current={sp.version === String(revision.version) ? "page" : undefined} className={`rounded border px-2 py-1 ${sp.version === String(revision.version) ? "bg-blue-50 border-blue-500 text-blue-800" : ""}`}>발행 v{revision.version}</Link>)}</div>
      <div className="mt-4 space-y-4">
        {requested != null && clamped && (
          <Notice>
            {requested} 은(는) 데이터 범위({minDate} ~ {maxDate}) 밖이라 {selected} 을(를)
            표시합니다.
          </Notice>
        )}

        {view == null ? (
          <div className="rounded-lg border border-neutral-200 bg-white p-6 text-center text-sm text-neutral-500">
            {sp.version ? `${selected}의 요청한 발행 버전이 없습니다. 최신 자료나 다른 발행 버전을 선택하세요.` : `${selected}에는 수집된 GA4 데이터가 없습니다. 다른 날짜를 선택하세요.`}
          </div>
        ) : (
          <>
            {/* 기준일·출처 — 과거 발행본의 앱인토스 자료는 GA4 와 기준일이 다를 수 있다. */}
            <div className="flex flex-wrap items-center gap-2 text-sm text-neutral-600">
              <span className="text-lg font-semibold text-neutral-900">{view.doc.refDate}</span>
              <SourceBadge view={view} />
              <span className="text-xs text-neutral-400">
                GA4 기준 {view.doc.refDate}
                {hasConsole(view.doc) && ` · 앱인토스 기준 ${view.doc.consoleMeta.refDate ?? "수집 없음"} · ${AIT_METRICS_ENDED_LABEL}`}
                {view.doc.consoleMeta.lagDays != null && view.doc.consoleMeta.lagDays > 0 && (
                  <span className="text-amber-600"> ({view.doc.consoleMeta.lagDays}일 지연)</span>
                )}
              </span>
            </div>
            {view.doc.consoleMeta.missing.length > 0 && (
              <p className="text-xs text-neutral-400">
                앱인토스 수집 없음: {view.doc.consoleMeta.missing.join(", ")}
              </p>
            )}

            <DailyEditionSummary doc={view.doc} version={view.version} />
            {view.version !== null && <a className="inline-block text-xs text-blue-700 underline" href={`/api/reports/daily?date=${selected}&version=${view.version}`}>이 발행 버전의 CSV 내려받기</a>}
            <HighlightSection doc={view.doc} />
            <SummaryCards doc={view.doc} />
            {trend ? <TrendCharts trend={trend} /> : <Notice>이 과거 발행본에는 고정된 그래프가 없습니다. 최신 자료 분석에서 현재 추이를 확인하세요.</Notice>}
            {sp.mode === "analysis" && <OperationsOverview />}
            <NarrativeBlock narrative={view.doc.narrative} />
            <DailyEditionCohorts doc={view.doc} />
            {view.doc.edition && <ProviderMetrics series={view.doc.edition.providerMetrics} />}
            <DailyEditionActions doc={view.doc} />

            <Panel title="앱별 비교">
              <AppBreakdownTable doc={view.doc} />
            </Panel>
            <DailyEditionSources doc={view.doc} />

            <div className="grid gap-3 lg:grid-cols-3">
              <Panel title="플랫폼 분해 (GA4 DAU)">
                <SplitBar
                  items={[
                    { label: "Android", value: view.doc.platform.android.dau, cls: "bg-emerald-500" },
                    { label: "iOS", value: view.doc.platform.ios.dau, cls: "bg-sky-500" },
                    { label: "Web", value: view.doc.platform.web.dau, cls: "bg-violet-500" },
                  ]}
                  empty="플랫폼 데이터 없음"
                />
              </Panel>
              <Panel title="게임 / 비게임 (GA4 DAU)">
                <SplitBar
                  items={[
                    { label: "게임", value: view.doc.segments.game.dau, cls: "bg-violet-500" },
                    { label: "앱", value: view.doc.segments.app.dau, cls: "bg-sky-500" },
                  ]}
                  empty="분해할 데이터 없음"
                />
                {hasConsole(view.doc) && <p className="mt-2 text-xs text-neutral-400">
                  앱인토스 광고 수익 — {view.doc.summary.console.listings ? `게임 ${won(view.doc.segments.game.iaaKrw)} · 앱 ${won(view.doc.segments.app.iaaKrw)}` : "미수집"}
                </p>}
              </Panel>
              {hasConsole(view.doc) && <Panel title={`앱인토스 유입경로 · ${AIT_METRICS_ENDED_LABEL}`}>
                <ReferrerList referrers={view.doc.referrers} />
              </Panel>}
            </div>

            <Panel title={hasConsole(view.doc) ? "수익과 비용 - 기간·통화별 확인" : "비용 - 이번 달 누적"}>
              <RevenueCostSection doc={view.doc} />
            </Panel>
          </>
        )}
      </div>
    </div>
  );
}
