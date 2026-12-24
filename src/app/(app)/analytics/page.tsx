import { activeGa4ConfigSelect } from "@/lib/ga4/config";
import { ConsoleMonthlyRevenue, type ConsoleRevenueAgg, type ConsoleMonthlyRevenueItem, type ConsoleMonthlyRevenueReport } from "@/components/analytics/ConsoleMonthlyRevenue";
import Link from "next/link";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { visibleAppWhere } from "@/lib/domain/app-visibility";
import { resolveGa4Target } from "@/lib/ga4/datasets";
import { dbDay } from "@/lib/analytics/metric-day";
import {
  type MetricDaily,
} from "@/components/analytics/MetricPanels";
// 범용(스펙 구동) 앱 컨텐츠 세부 지표 — 모든 게임의 단일 렌더러. lucid-chess/happy-farm/
// foam-party/crossword-puzzle 등 스펙(content-registry)이 등록된 앱은 모두 이 경로로 렌더된다.
import { AIT_METRICS_ENDED_LABEL, resolveAitTarget, listingsForSlug, primaryListingForSlug } from "@/lib/analytics/ait-apps";
import { type ConsoleMetricDaily } from "@/components/analytics/ConsolePanels";
import {
  aggConsoleWindow,
  completePeriodChangePct,
  consoleMonthWindow,
  formatConsoleWindowRow,
  rankConsoleWindows,
} from "@/lib/analytics/console-window";

export const dynamic = "force-dynamic";

const pct = (v: number | null): string => (v == null ? "—" : `${v}%`);

export default async function AnalyticsPage({
  searchParams,
}: {
  searchParams: Promise<{ app?: string; market?: string }>;
}) {
  const sp = await searchParams;

  const allApps = await prisma.app.findMany({
    where: visibleAppWhere,
    orderBy: { displayName: "asc" },
    select: {
      id: true,
      slug: true,
      displayName: true,
      firebaseProject: true,
      ga4Dataset: true, configRevisions: activeGa4ConfigSelect,
      aitWorkspaceId: true,
      aitMiniAppId: true,
      opsManifest: true,
    },
  });
  // 탭 = GA4 대상 ∪ 콘솔 대상. 개요는 소스별로 각각 렌더한다.
  const ga4Apps = allApps.filter((a) => resolveGa4Target(a));
  const consoleApps = allApps.filter((a) => resolveAitTarget(a));
  const apps = allApps.filter((a) => resolveGa4Target(a) || resolveAitTarget(a));
  const selected = apps.find((a) => a.slug === sp.app) ?? null;

  if (selected) redirect(`/apps/${selected.id}/metrics${sp.market ? `?market=${encodeURIComponent(sp.market)}` : ""}`);
  return (
    <div className="px-4 py-6 sm:p-8">
      <h1 className="text-xl font-semibold">지표 분석</h1>
      <p className="mt-1 mb-4 text-sm text-neutral-500">
        GA4(BigQuery, 매일 수집) 일별 스냅샷 · 전일 자료 - 수집 지연 가능 · 앱인토스 지표는 {AIT_METRICS_ENDED_LABEL}로 과거 자료만 표시
      </p>

      {/* 앱 선택 탭 */}
      <div className="mb-5 flex flex-wrap gap-1.5">
        <TabLink href="/analytics" active={!selected} label="전체" />
        {apps.map((a) => (
          <TabLink
            key={a.id}
            href={`/apps/${a.id}/metrics`}
            active={false}
            label={a.displayName}
          />
        ))}
      </div>

      {apps.length === 0 ? (
        <Notice>지표 대상 앱이 없습니다. (GA4 ga4Dataset 매핑 또는 콘솔 aitMiniAppId/ait-apps 표 확인)</Notice>
      ) : (
        <Overview ga4Apps={ga4Apps} consoleApps={consoleApps} />
      )}
    </div>
  );
}

type AppRef = { id: string; slug: string; displayName: string; aitMiniAppId?: number | null };

interface ConsoleRevenueGroup {
  appId: string;
  miniAppId: number;
  _count: { _all: number };
  _sum: { iaaImpressions: number | null; iaaEarningKrw: number | null };
}

const emptyRevenue = (): ConsoleRevenueAgg => ({ observedDays: 0, impressions: 0, earningKrw: 0 });
const revenueKey = (appId: string, miniAppId: number): string => `${appId}:${miniAppId}`;
const monthLabel = (d: Date): string => `${d.getUTCFullYear()}년 ${d.getUTCMonth() + 1}월`;

function revenueMap(groups: ConsoleRevenueGroup[]): Map<string, ConsoleRevenueAgg> {
  return new Map(
    groups.map((g) => [
      revenueKey(g.appId, g.miniAppId),
      {
        observedDays: g._count._all,
        impressions: g._sum.iaaImpressions ?? 0,
        earningKrw: g._sum.iaaEarningKrw ?? 0,
      },
    ]),
  );
}

function sumRevenue(values: ConsoleRevenueAgg[]): ConsoleRevenueAgg {
  return values.reduce(
    (sum, value) => ({
      observedDays: sum.observedDays + value.observedDays,
      impressions: sum.impressions + value.impressions,
      earningKrw: sum.earningKrw + value.earningKrw,
    }),
    emptyRevenue(),
  );
}

/** 최신 수집 기준일까지 리스팅별 이번 달 MTD·전월 동기간·전월 전체 예상 광고수익을 집계한다. */
async function loadConsoleMonthlyRevenue(apps: AppRef[]): Promise<ConsoleMonthlyRevenueReport | null> {
  if (apps.length === 0) return null;
  const targets = apps.flatMap((app) => {
    const listings = listingsForSlug(app.slug);
    if (listings.length > 0) {
      return listings.map((listing) => ({
        app,
        miniAppId: listing.miniAppId,
        listingLabel: listing.label,
      }));
    }
    return app.aitMiniAppId == null
      ? []
      : [{ app, miniAppId: app.aitMiniAppId, listingLabel: app.slug }];
  });
  if (targets.length === 0) return null;
  const listingScope = targets.map(({ app, miniAppId }) => ({ appId: app.id, miniAppId }));
  const latest = await prisma.appConsoleMetricDaily.findFirst({
    where: { OR: listingScope },
    orderBy: { date: "desc" },
    select: { date: true },
  });
  if (!latest) return null;

  const window = consoleMonthWindow(latest.date);
  const [currentGroups, previousComparableGroups, previousFullGroups] = await Promise.all([
    prisma.appConsoleMetricDaily.groupBy({
      by: ["appId", "miniAppId"],
      where: {
        OR: listingScope,
        iaaImpressions: { not: null }, iaaEarningKrw: { not: null },
        date: { gte: window.currentStart, lt: window.currentEndExclusive },
      },
      _count: { _all: true },
      _sum: { iaaImpressions: true, iaaEarningKrw: true },
    }),
    prisma.appConsoleMetricDaily.groupBy({
      by: ["appId", "miniAppId"],
      where: {
        OR: listingScope,
        iaaImpressions: { not: null }, iaaEarningKrw: { not: null },
        date: { gte: window.previousStart, lt: window.previousComparableEndExclusive },
      },
      _count: { _all: true },
      _sum: { iaaImpressions: true, iaaEarningKrw: true },
    }),
    prisma.appConsoleMetricDaily.groupBy({
      by: ["appId", "miniAppId"],
      where: {
        OR: listingScope,
        iaaImpressions: { not: null }, iaaEarningKrw: { not: null },
        date: { gte: window.previousStart, lt: window.previousEndExclusive },
      },
      _count: { _all: true },
      _sum: { iaaImpressions: true, iaaEarningKrw: true },
    }),
  ]);

  const currentByListing = revenueMap(currentGroups);
  const previousComparableByListing = revenueMap(previousComparableGroups);
  const previousFullByListing = revenueMap(previousFullGroups);
  const items = targets.map(({ app, miniAppId, listingLabel }) => {
    const key = revenueKey(app.id, miniAppId);
    const current = currentByListing.get(key) ?? emptyRevenue();
    const previousComparable = previousComparableByListing.get(key) ?? emptyRevenue();
    const previousFull = previousFullByListing.get(key) ?? emptyRevenue();
    return {
      key,
      appName: app.displayName,
      listingLabel,
      miniAppId,
      current,
      previousComparable,
      previousFull,
      changePct: completePeriodChangePct({
        currentValue: current.earningKrw,
        previousValue: previousComparable.earningKrw,
        currentObserved: current.observedDays,
        currentExpected: window.currentElapsedDays,
        previousObserved: previousComparable.observedDays,
        previousExpected: window.previousComparableDays,
      }),
    } satisfies ConsoleMonthlyRevenueItem;
  });

  const currentTotal = sumRevenue(items.map((item) => item.current));
  const previousComparableTotal = sumRevenue(items.map((item) => item.previousComparable));
  const previousFullTotal = sumRevenue(items.map((item) => item.previousFull));
  return {
    reportDate: window.reportDate,
    currentLabel: monthLabel(window.currentStart),
    previousLabel: monthLabel(window.previousStart),
    currentElapsedDays: window.currentElapsedDays,
    previousComparableDays: window.previousComparableDays,
    previousCalendarDays: window.previousCalendarDays,
    targetListings: targets.length,
    items,
    currentTotal,
    previousComparableTotal,
    previousFullTotal,
    changePct: completePeriodChangePct({
      currentValue: currentTotal.earningKrw,
      previousValue: previousComparableTotal.earningKrw,
      currentObserved: currentTotal.observedDays,
      currentExpected: targets.length * window.currentElapsedDays,
      previousObserved: previousComparableTotal.observedDays,
      previousExpected: targets.length * window.previousComparableDays,
    }),
  };
}

async function Overview({ ga4Apps, consoleApps }: { ga4Apps: AppRef[]; consoleApps: AppRef[] }) {
  const [ga4Items, consoleItems, consoleWindows, monthlyRevenue] = await Promise.all([
    Promise.all(
      ga4Apps.map(async (a) => ({
        app: a,
        latest: (await prisma.appMetricDaily.findFirst({
          where: { appId: a.id },
          orderBy: { date: "desc" },
        })) as unknown as MetricDaily | null,
      })),
    ),
    // 개요 단일값은 primary 리스팅만(한 App 에 리스팅이 여럿이면 섞이지 않게 miniAppId 로 스코프).
    Promise.all(
      consoleApps.map(async (a) => ({
        app: a,
        latest: (await prisma.appConsoleMetricDaily.findFirst({
          where: { appId: a.id, miniAppId: primaryListingForSlug(a.slug)?.miniAppId },
          orderBy: { date: "desc" },
        })) as unknown as ConsoleMetricDaily | null,
      })),
    ),
    // 최근 7일 집계(앱별 primary 리스팅 최근 7개 수집 row).
    Promise.all(
      consoleApps.map(async (a) => ({
        app: a,
        agg: aggConsoleWindow(
          (await prisma.appConsoleMetricDaily.findMany({
            where: { appId: a.id, miniAppId: primaryListingForSlug(a.slug)?.miniAppId },
            orderBy: { date: "desc" },
            take: 7,
          })) as unknown as ConsoleMetricDaily[],
        ),
      })),
    ),
    loadConsoleMonthlyRevenue(consoleApps),
  ]);

  // 최근 7일 집계 비교는 DAU 합 내림차순(데이터 없는 앱은 뒤).
  const windowRanked = rankConsoleWindows(consoleWindows);

  return (
    <div className="space-y-6">
      {ga4Apps.length > 0 && (
        <div>
          <div className="mb-2 text-sm font-semibold text-neutral-700">GA4 지표</div>
          <div className="overflow-x-auto rounded-lg border border-neutral-200 bg-white">
            <table className="w-full min-w-[760px] text-sm">
              <thead>
                <tr className="border-b border-neutral-200 bg-neutral-50 text-left text-xs text-neutral-500">
                  <th className="px-3 py-2">앱</th>
                  <th className="px-3 py-2">기준일</th>
                  <th className="px-3 py-2 text-right">DAU</th>
                  <th className="px-3 py-2 text-right">신규</th>
                  <th className="px-3 py-2 text-right">D1</th>
                  <th className="px-3 py-2 text-right">D7</th>
                  <th className="px-3 py-2 text-right">CTA 노출</th>
                  <th className="px-3 py-2 text-right">완료</th>
                  <th className="px-3 py-2 text-right">실제 노출</th>
                </tr>
              </thead>
              <tbody>
                {ga4Items.map(({ app, latest }) => (
                  <tr key={app.id} className="border-b border-neutral-100 last:border-0 hover:bg-neutral-50">
                    <td className="px-3 py-2">
                      <Link href={`/analytics?app=${app.slug}`} className="font-medium hover:underline">
                        {app.displayName}
                      </Link>
                    </td>
                    <td className="px-3 py-2 text-xs text-neutral-500">{latest ? dbDay(latest.date) : "—"}</td>
                    <td className="px-3 py-2 text-right">{latest ? latest.dau : "—"}</td>
                    <td className="px-3 py-2 text-right">{latest ? latest.newUsers : "—"}</td>
                    <td className="px-3 py-2 text-right text-neutral-600">{latest ? pct(latest.d1Pct) : "—"}</td>
                    <td className="px-3 py-2 text-right text-neutral-600">{latest ? pct(latest.d7Pct) : "—"}</td>
                    <td className="px-3 py-2 text-right text-neutral-600">
                      {latest ? latest.adCtaImpressions : "—"}
                    </td>
                    <td className="px-3 py-2 text-right text-neutral-600">
                      {latest ? latest.adCompletions : "—"}
                    </td>
                    <td className="px-3 py-2 text-right text-neutral-600">
                      {latest ? latest.networkAdImpressions : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {consoleApps.length > 0 && (
        <div className="space-y-6">
          {monthlyRevenue && <ConsoleMonthlyRevenue report={monthlyRevenue} />}

          {/* 최근 7일 집계 비교(내가 보여준 앱 전체 비교표) */}
          <div>
            <div className="mb-2 text-sm font-semibold text-neutral-700">
              앱인토스 콘솔 지표 · 마지막 7일 집계 · {AIT_METRICS_ENDED_LABEL}
            </div>
            <div className="overflow-x-auto rounded-lg border border-neutral-200 bg-white">
              <table className="w-full min-w-[640px] text-sm">
                <thead>
                  <tr className="border-b border-neutral-200 bg-neutral-50 text-left text-xs text-neutral-500">
                    <th className="px-3 py-2">앱</th>
                    <th className="px-3 py-2">기간</th>
                    <th className="px-3 py-2 text-right">DAU 합</th>
                    <th className="px-3 py-2 text-right">일평균</th>
                    <th className="px-3 py-2 text-right">신규</th>
                    <th className="px-3 py-2 text-right">세션(평균)</th>
                    <th className="px-3 py-2 text-right">광고노출</th>
                    <th className="px-3 py-2 text-right">광고수익</th>
                  </tr>
                </thead>
                <tbody>
                  {windowRanked.map(({ app, agg }) => {
                    const d = formatConsoleWindowRow(agg, dbDay);
                    return (
                      <tr key={app.id} className="border-b border-neutral-100 last:border-0 hover:bg-neutral-50">
                        <td className="px-3 py-2">
                          <Link href={`/analytics?app=${app.slug}`} className="font-medium hover:underline">
                            {app.displayName}
                          </Link>
                        </td>
                        <td className="px-3 py-2 text-xs text-neutral-500">{d.period}</td>
                        <td className="px-3 py-2 text-right">{d.dauSum}</td>
                        <td className="px-3 py-2 text-right text-neutral-600">{d.dauAvg}</td>
                        <td className="px-3 py-2 text-right">{d.newSum}</td>
                        <td className="px-3 py-2 text-right text-neutral-600">{d.sessAvg}</td>
                        <td className="px-3 py-2 text-right text-neutral-600">{d.iaaImpSum}</td>
                        <td className="px-3 py-2 text-right text-neutral-600">{d.iaaEarnKrw}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* 최신 기준일 스냅샷 */}
          <div>
            <div className="mb-2 text-sm font-semibold text-neutral-700">
              앱인토스 콘솔 지표 · 마지막 기준일 · {AIT_METRICS_ENDED_LABEL}
            </div>
            <div className="overflow-x-auto rounded-lg border border-neutral-200 bg-white">
              <table className="w-full min-w-[560px] text-sm">
                <thead>
                  <tr className="border-b border-neutral-200 bg-neutral-50 text-left text-xs text-neutral-500">
                    <th className="px-3 py-2">앱</th>
                    <th className="px-3 py-2">기준일</th>
                    <th className="px-3 py-2 text-right">DAU</th>
                    <th className="px-3 py-2 text-right">신규</th>
                    <th className="px-3 py-2 text-right">세션</th>
                    <th className="px-3 py-2 text-right">광고노출</th>
                    <th className="px-3 py-2 text-right">광고수익</th>
                  </tr>
                </thead>
                <tbody>
                  {consoleItems.map(({ app, latest }) => (
                    <tr key={app.id} className="border-b border-neutral-100 last:border-0 hover:bg-neutral-50">
                      <td className="px-3 py-2">
                        <Link href={`/analytics?app=${app.slug}`} className="font-medium hover:underline">
                          {app.displayName}
                        </Link>
                      </td>
                      <td className="px-3 py-2 text-xs text-neutral-500">{latest ? dbDay(latest.date) : "—"}</td>
                      <td className="px-3 py-2 text-right">{latest ? latest.dau : "—"}</td>
                      <td className="px-3 py-2 text-right">{latest ? latest.newUsers : "—"}</td>
                      <td className="px-3 py-2 text-right text-neutral-600">
                        {latest?.avgSessionSec != null ? `${Math.round(latest.avgSessionSec)}초` : "—"}
                      </td>
                      <td className="px-3 py-2 text-right text-neutral-600">{latest?.iaaImpressions ?? "—"}</td>
                      <td className="px-3 py-2 text-right text-neutral-600">
                        {latest?.iaaEarningKrw != null ? `₩${Math.round(latest.iaaEarningKrw).toLocaleString("ko-KR")}` : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function TabLink({ href, active, label }: { href: string; active: boolean; label: string }) {
  return (
    <Link
      href={href}
      className={`rounded px-3 py-1.5 text-sm font-medium transition ${
        active ? "bg-neutral-900 text-white" : "bg-neutral-100 text-neutral-600 hover:bg-neutral-200"
      }`}
    >
      {label}
    </Link>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-neutral-200 bg-white p-6 text-center text-sm text-neutral-500">
      {children}
    </div>
  );
}
