import { prisma } from "@/lib/prisma";
import { visibleAppWhere } from "@/lib/domain/app-visibility";
import { configRevisionPayloadSchema } from "@/lib/control-plane/contracts";
import { admobGaps, appMissingGa4, appsMissingAppleAnalytics, playReportGaps, unconnectedGa4Properties, type ConnectionApp } from "@/lib/analytics/connection-gaps";
import { lastElapsedMetricDay, metricDayOf, shiftMetricDay, toDbDay } from "@/lib/analytics/metric-day";
import { listAdmobApps, listAdmobPublisherIds } from "@/lib/analytics/providers/admob";
import { listPlayInstallPackages, PLAY_REPORT_BUCKETS } from "@/lib/analytics/providers/play-reports";
import { listGa4PropertyIds, readGa4PropertyStreams } from "@/lib/ga4/admin";
import { activeGa4ConfigSelect } from "@/lib/ga4/config";
import { resolveGa4Target } from "@/lib/ga4/datasets";
import { queryEventCounts } from "@/lib/ga4/event-counts";
import { recordCollectionIssue } from "@/lib/notifications/collection-issues";

export const METRIC_CONNECTION_JOB = "backoffice-metric-connections";
export const STORE_REPORT_CONNECTION_JOB = "backoffice-store-report-connections";
const RECENT_EVENT_DAYS = 30;
const STORE_OBSERVATION_DAYS = 7;

const defaultPorts = { listGa4PropertyIds, readGa4PropertyStreams, queryEventCounts };

async function connectionApps(now: Date): Promise<ConnectionApp[]> {
  const rows = await prisma.app.findMany({ where: visibleAppWhere, orderBy: { slug: "asc" }, select: {
    id: true, slug: true, status: true, firebaseProject: true, playPackage: true, iosBundle: true, ga4Dataset: true, configRevisions: activeGa4ConfigSelect } });
  // 순위 수집은 App Store 공개 페이지를 찾은 앱만 저장한다. 순위권 밖이어도 관측은 남는다.
  const published = new Set((await prisma.marketObservation.findMany({ distinct: ["appId"], select: { appId: true }, where: {
    kind: "category_rank", target: { startsWith: "app-store:" }, day: { gte: toDbDay(shiftMetricDay(metricDayOf(now), -STORE_OBSERVATION_DAYS)) } } })).map((row) => row.appId));
  return rows.map((app) => {
    const config = configRevisionPayloadSchema.safeParse(app.configRevisions[0]?.payload);
    const sources = (config.success && config.data.analyticsSources || []).filter((source) => source.enabled);
    const apple = sources.find((source) => source.source === "apple-analytics");
    return { slug: app.slug, active: app.status === "ACTIVE", firebaseProject: app.firebaseProject, playPackage: app.playPackage, iosBundle: app.iosBundle,
      ga4Dataset: resolveGa4Target(app)?.dataset ?? null,
      ga4Disabled: config.success && config.data.ga4?.enabled === false,
      appleConnected: Boolean(apple),
      appleAppId: apple?.resourceId ?? null,
      playReportsConnected: sources.some((source) => source.source === "play-reports"),
      admobAppIds: sources.flatMap((source) => source.source === "admob" ? [source.resourceId] : []),
      onAppStore: published.has(app.id) };
  });
}

/** 이벤트가 들어오는 GA4 속성이 있는데 수집하지 않는 앱. */
async function ga4Gaps(apps: ConnectionApp[], now: Date, ports: typeof defaultPorts): Promise<string[]> {
  const end = lastElapsedMetricDay(now);
  const propertyIds = await ports.listGa4PropertyIds();
  // 수집 계정이 접근 권한을 잃으면 오류가 아니라 빈 목록이 온다.
  if (!propertyIds.length) throw new Error("GA4_PROPERTIES_NOT_VISIBLE");
  const gaps: string[] = [];
  for (const propertyId of unconnectedGa4Properties(propertyIds, apps)) {
    const app = appMissingGa4(await ports.readGa4PropertyStreams(propertyId), apps);
    if (!app) continue;
    const counts = await ports.queryEventCounts(`analytics_${propertyId}`, shiftMetricDay(end, 1 - RECENT_EVENT_DAYS), end);
    if ([...counts.values()].some((count) => count > 0)) gaps.push(`${app.slug}: GA4 연결 없음(속성 ${propertyId})`);
  }
  return gaps;
}

/**
 * 공개했거나 이벤트가 들어오는데 지표 연결이 없는 앱을 찾아 하나의 장애로 알린다.
 * 확인하지 못한 항목을 정상으로 처리하지 않는다.
 */
export async function checkMetricConnections(now: Date, runId: string, ports: typeof defaultPorts = defaultPorts): Promise<{ gaps: string[]; unverified: string[] }> {
  const apps = await connectionApps(now);
  const gaps: string[] = [], unverified: string[] = [];
  try { gaps.push(...await ga4Gaps(apps, now, ports)); }
  catch (error) {
    console.error("[metric-connections] GA4 속성 확인 실패", error);
    unverified.push("GA4 속성 확인 실패");
  }
  if (apps.some((app) => app.onAppStore)) gaps.push(...appsMissingAppleAnalytics(apps).map((app) => `${app.slug}: App Store 분석 연결 없음`));
  else unverified.push("App Store 공개 여부 확인 실패");
  await recordCollectionIssue({ job: METRIC_CONNECTION_JOB, runId, at: now, failed: gaps.length + unverified.length > 0,
    target: "앱 지표 연결", items: [...gaps, ...unverified], period: metricDayOf(now),
    cause: gaps.length ? "스토어나 GA4에는 자료가 있는데 백오피스 수집 설정에 연결이 없음" : "원본 조회 실패로 빠진 앱이 있는지 알 수 없음",
    action: gaps.length ? "docs/UNIFIED_METRICS.md의 새 앱 연결 절차로 추가하고, 수집하지 않을 앱이면 중앙 설정에서 GA4를 끄거나 앱을 숨기세요." : "실행 로그에서 GA4 관리 API와 스토어 순위 수집 상태를 확인하세요." });
  return { gaps, unverified };
}

const storePorts = { listPlayInstallPackages, listAdmobPublisherIds, listAdmobApps };

/** 이번 달과 지난달 설치 보고서, AdMob 앱 목록에 있는데 수집하지 않는 앱. Play와 AdMob 권한이 있는 수집 작업에서 부른다. */
export async function checkStoreReportConnections(now: Date, runId: string, ports: typeof storePorts = storePorts): Promise<{ gaps: string[]; unverified: string[] }> {
  const apps = await connectionApps(now), today = metricDayOf(now);
  const months = [today, shiftMetricDay(`${today.slice(0, 7)}-01`, -1)].map((day) => day.slice(0, 7).replace("-", ""));
  const gaps: string[] = [], unverified: string[] = [];
  let installPackages = 0;
  for (const { bucket, account, managed } of PLAY_REPORT_BUCKETS) {
    try {
      const packages = await ports.listPlayInstallPackages(bucket, months);
      installPackages += packages.length;
      gaps.push(...playReportGaps(packages, managed, apps).map(({ app, packageName }) => app ? `${app.slug}: Google Play 설치 연결 없음(${bucket})` : `${packageName}: ${account} 계정에 있는데 백오피스에 등록되지 않음`));
    } catch (error) {
      console.error("[metric-connections] Play 보고서 목록 확인 실패", account, error instanceof Error ? error.message : error);
      unverified.push(`Google Play 보고서 목록 확인 실패(${account})`);
    }
  }
  // 정리 중인 계정은 비어 있을 수 있지만 모든 계정이 비면 파일 이름이나 위치가 바뀐 것이다.
  if (!installPackages && !unverified.length) unverified.push("Google Play 설치 보고서가 어느 계정에도 없음");
  try {
    const publishers = await ports.listAdmobPublisherIds();
    if (!publishers.length) throw new Error("ADMOB_ACCOUNT_NOT_VISIBLE");
    for (const publisher of publishers) gaps.push(...admobGaps(await ports.listAdmobApps(publisher), apps).map(({ app, platform, admobAppId }) => `${app.slug}: AdMob ${platform === "IOS" ? "iOS" : "Android"} 연결 없음(${admobAppId})`));
  } catch (error) {
    console.error("[metric-connections] AdMob 앱 목록 확인 실패", error instanceof Error ? error.message : error);
    unverified.push("AdMob 앱 목록 확인 실패");
  }
  await recordCollectionIssue({ job: STORE_REPORT_CONNECTION_JOB, runId, at: now, failed: gaps.length + unverified.length > 0,
    target: "앱 스토어·광고 보고 연결", items: [...gaps, ...unverified], period: today,
    cause: gaps.length ? "Google Play나 AdMob에는 앱이 있는데 백오피스 수집 설정에 연결이 없음" : "원본 조회 실패로 빠진 앱이 있는지 알 수 없음",
    action: gaps.length ? "docs/UNIFIED_METRICS.md의 새 앱 연결 절차로 추가하고, 수집하지 않을 앱이면 앱을 숨기세요." : "확장 지표 수집 작업의 로그에서 Play 공용 계정과 AdMob 동의 상태를 확인하세요." });
  return { gaps, unverified };
}
