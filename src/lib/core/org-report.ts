import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  dbDay,
  lastElapsedMetricDay,
  metricDayWindow,
  metricDaysBetween,
  toDbDay,
  shiftMetricDay,
} from "@/lib/analytics/metric-day";
import { ga4CoverageByDay } from "@/lib/analytics/coverage";
import { visibleAppWhere } from "@/lib/domain/app-visibility";
import {
  baselineOf,
  collectHighlightData,
  dailyReportContext,
  type HighlightData,
} from "@/lib/core/metric-highlights";
import { reportD1Retention } from "@/lib/report/retention";
import { keepConsoleFacts, NO_CONSOLE } from "@/lib/report/ended-console";
import {
  ORG_REPORT_SCHEMA_VERSION,
  parseOrgReportDocument,
  serializeMovement,
  type OrgReportDocument,
} from "@/lib/core/org-report-schema";

// Org 종합 지표 보고서.
//
// 발행은 report/daily-publication.ts에서 입력 고정과 전송을 분리한다. 이 모듈은 문서 조립과 조회를
// 딱 한 번 수행해 (1) 스냅샷(OrgReportDaily) 저장과 (2) Slack 하이라이트 발송이
// 항상 같은 수치·판정·해설을 싣게 한다. 스냅샷 저장에 실패하면 발송하지 않는다 —
// 500 으로 cron 재시도를 받고, outbox dedupeKey 가 이중 발송을 막는다(SENT 는 재발송
// 되지 않는다).
//
// 조회(getOrgReport)는 스냅샷 우선이고, 없거나 파싱에 실패한 날짜만 원본 테이블에서
// 같은 조립기로 재계산한다(저장하지 않음). 비용·LLM 해설은 과거 시점을 복원할 수
// 없어 재계산 문서에서는 null 이다.
//
// 추이 그래프(orgTrendSeries)는 스냅샷이 아니라 항상 원본 시계열을 읽는다 — GA4 는
// 매일 최근 N일(analytics-collect WINDOW_DAYS) 창을 재집계하므로 스냅샷을 이어 붙이면
// 낡은 값이 남는다.

type Ga4Summary = OrgReportDocument["summary"]["ga4"];
type PlatformSplit = OrgReportDocument["platform"];
type SegmentCell = OrgReportDocument["segments"]["game"];
type AppEntry = OrgReportDocument["apps"][number];

/** 조립된 문서 → 발췌 스칼라(피커/목록 조회용). */
function excerptOf(doc: OrgReportDocument) {
  const tally = (verdict: "highlight" | "lowlight") =>
    doc.movements.filter((movement) => movement.verdict === verdict).length;
  return {
    ga4Dau: doc.summary.ga4.dau,
    consoleIaaKrw: doc.summary.console.iaaKrw,
    consoleIapKrw: doc.summary.console.iapTrxKrw,
    highlightCount: tally("highlight"),
    lowlightCount: tally("lowlight"),
    consoleLagDays: doc.consoleMeta.lagDays,
    narrated: doc.narrative != null,
  };
}

/**
 * 적재된 재료 → 보고서 문서(순수 조립, DB/LLM/외부 호출 없음).
 * 수치 규칙은 Slack 하이라이트와 동일하다: GA4 합계는 기준일 스냅샷이 있는 앱만.
 */
export function assembleOrgReportDocument(input: {
  data: HighlightData;
  narrative: string | null;
  costs: OrgReportDocument["costs"];
  origin: OrgReportDocument["origin"];
  generatedAt: Date;
  /** 해설 생성 출처(선택). 어느 모델이 어떤 지시로 썼는지. */
  narrativeMeta?: OrgReportDocument["narrativeMeta"];
  /** 덮이기 전 발행 수치(선택). 소급 재계산에서만 채운다. */
  superseded?: OrgReportDocument["superseded"];
  /** 발행 기록. 정정 판단의 근거이자 "그때 무엇을 보고 그 숫자를 냈는가"의 기록이다. */
  published?: OrgReportDocument["published"];
}): OrgReportDocument {
  const { data } = input;
  const latestGa4 = data.ga4Series.map((series) => series.rowsDesc[0]);
  const previousDay = shiftMetricDay(data.refDate, -1);
  const prior = (series: HighlightData["ga4Series"][number]) => series.rowsDesc.find((row) => dbDay(row.date) === previousDay);
  const sum = <T>(rows: readonly T[], pick: (row: T) => number): number =>
    rows.reduce((total, row) => total + pick(row), 0);

  const ga4Summary: Ga4Summary = {
    dau: data.totals.ga4Dau.latest,
    dauPrev: data.totals.ga4Dau.previous,
    newUsers: sum(latestGa4, (row) => row.newUsers),
    engagedUsers: sum(latestGa4, (row) => row.engagedUsers),
    adCompletions: sum(latestGa4, (row) => row.adCompletions),
    apps: data.totals.ga4Dau.apps,
  };

  // 전일 합은 기준일 합과 같은 앱 집합에서 나온다(기존 totals 규칙). 앱이 없으면 null.
  const prevOrNull = (total: number): number | null =>
    data.ga4Series.length && data.ga4Series.every((series) => prior(series)) ? total : null;
  const platform: PlatformSplit = {
    android: {
      dau: sum(latestGa4, (row) => row.dauAndroid),
      dauPrev: prevOrNull(
        sum(data.ga4Series, (s) => prior(s)?.dauAndroid ?? 0),
      ),
    },
    ios: {
      dau: sum(latestGa4, (row) => row.dauIos),
      dauPrev: prevOrNull(
        sum(data.ga4Series, (s) => prior(s)?.dauIos ?? 0),
      ),
    },
    web: {
      dau: sum(latestGa4, (row) => row.dauWeb),
      dauPrev: prevOrNull(
        sum(data.ga4Series, (s) => prior(s)?.dauWeb ?? 0),
      ),
    },
  };

  const segment = (type: "GAME" | "APP"): SegmentCell => {
    const ga4 = data.ga4Series.filter((series) => series.app.type === type);
    const slugs = new Set(
      data.scopeApps ? data.scopeApps.filter((app) => app.type === type).map((app) => app.slug) : ga4.map((series) => series.app.slug),
    );
    return {
      apps: slugs.size,
      dau: sum(ga4, (series) => series.rowsDesc[0].dau),
      dauPrev: ga4.length && ga4.every((series) => prior(series))
        ? sum(ga4, (series) => prior(series)!.dau)
        : null,
      iaaKrw: null,
      iapTrxKrw: null,
    };
  };

  // 앱별 분해: 보고 대상 앱을 displayName 순으로 싣는다.
  const entries = new Map<string, AppEntry>();
  const entryOf = (app: {
    slug: string;
    displayName: string;
    type: "APP" | "GAME";
  }): AppEntry => {
    let entry = entries.get(app.slug);
    if (!entry) {
      entry = {
        slug: app.slug,
        displayName: app.displayName,
        type: app.type,
        ga4: null,
        listings: [],
      };
      entries.set(app.slug, entry);
    }
    return entry;
  };
  for (const series of data.ga4Series) {
    const latest = series.rowsDesc[0];
    entryOf(series.app).ga4 = {
      date: dbDay(latest.date),
      dau: latest.dau,
      dauPrev: prior(series)?.dau ?? null,
      dau7dMedian: baselineOf(series.rowsDesc.slice(1).filter((row) => metricDaysBetween(data.refDate, dbDay(row.date)) <= 7).map((row) => row.dau)),
      newUsers: latest.newUsers,
      d1Pct: latest.d1Pct,
      engagedUsers: latest.engagedUsers,
      adCompletions: latest.adCompletions,
      dauAndroid: latest.dauAndroid,
      dauIos: latest.dauIos,
      dauWeb: latest.dauWeb,
    };
  }
  for (const app of data.scopeApps ?? []) entryOf(app);

  return {
    version: ORG_REPORT_SCHEMA_VERSION,
    refDate: data.refDate,
    generatedAt: input.generatedAt.toISOString(),
    origin: input.origin,
    summary: { ga4: ga4Summary, console: NO_CONSOLE.summary },
    platform,
    segments: { game: segment("GAME"), app: segment("APP") },
    apps: [...entries.values()].sort((a, b) =>
      a.displayName.localeCompare(b.displayName, "ko"),
    ),
    movements: data.movements.map(serializeMovement),
    referrers: [],
    retention: reportD1Retention(
      data.refDate,
      data.ga4Series,
      data.ga4Series.length + data.ga4Gaps.length,
    ),
    narrative: input.narrative,
    costs: input.costs,
    consoleMeta: NO_CONSOLE.meta,
    narrativeMeta: input.narrativeMeta ?? null,
    superseded: input.superseded ?? null,
    published: input.published ?? null,
  };
}

export async function saveOrgReport(
  doc: OrgReportDocument,
  db?: Prisma.TransactionClient,
): Promise<{ version: number }> {
  const date = toDbDay(doc.refDate);
  const common = {
    schemaVersion: ORG_REPORT_SCHEMA_VERSION,
    generatedAt: new Date(doc.generatedAt),
    ...excerptOf(doc),
  };
  const save = async (tx: Prisma.TransactionClient) => {
    const { version } = await tx.orgReportDaily.upsert({
      where: { date },
      create: { date, report: {}, ...common },
      update: { version: { increment: 1 }, ...common },
      select: { version: true },
    });
    // Prisma의 Json 인자는 엔진이 필드마다 풀어 10MiB 문서 하나에 약 600MiB를 쓴다.
    // 본문은 문자열로 한 번만 보내고, 버전 보존본은 DB 안에서 복사한다.
    await tx.$executeRaw`UPDATE org_report_daily SET report = ${JSON.stringify(doc)} WHERE date = ${date}`;
    await tx.orgReportRevision.create({
      data: {
        date,
        version,
        schemaVersion: common.schemaVersion,
        report: {},
        generatedAt: common.generatedAt,
      },
      select: { id: true },
    });
    await tx.$executeRaw`
      UPDATE org_report_revision revision
      JOIN org_report_daily daily ON daily.date = revision.date AND daily.version = revision.version
      SET revision.report = daily.report
      WHERE revision.date = ${date} AND revision.version = ${version}`;
    return { version };
  };
  return db ? save(db) : prisma.$transaction(save);
}

/**
 * 특정 날짜의 보고서를 원본에서 재계산한다. persist=true 면 스냅샷으로 저장(수동
 * 재발행/백필)하고, 아니면 조회 전용이다. 그 날짜에 GA4 데이터가 전혀 없으면 null.
 */
export async function buildOrgReportForDate(
  refDate: string,
  options: { persist?: boolean; now?: Date } = {},
): Promise<{ doc: OrgReportDocument; version: number | null } | null> {
  const now = options.now ?? new Date();
  const data = await collectHighlightData(now, refDate);
  if (data.ga4Series.length === 0) return null;
  const stored = parseOrgReportDocument(
    (await prisma.orgReportDaily.findUnique({ where: { date: toDbDay(refDate) } }))?.report,
  );
  const recomputed = assembleOrgReportDocument({
    data,
    // 재계산은 결정적 수치만 — LLM 해설과 비용(월누적 실시간 조회)은 과거 복원이 불가하다.
    narrative: null,
    costs: null,
    origin: "recomputed",
    generatedAt: now,
  });
  const doc = stored ? keepConsoleFacts(stored, recomputed) : recomputed;
  if (!options.persist) return { doc, version: null };
  const { version } = await saveOrgReport(doc);
  return { doc, version };
}

export interface OrgReportView {
  doc: OrgReportDocument;
  /** snapshot=저장된 발행문 그대로, recomputed=조회 시점 재계산(저장하지 않음). */
  source: "snapshot" | "recomputed";
  version: number | null;
  generatedAt: Date | null;
}

/**
 * 날짜별 보고서 조회. date 미지정이면 최신 확정일(D-1). 스냅샷 우선, 없거나 파싱
 * 실패면 재계산 fallback. 그 날짜에 데이터가 전혀 없으면(미래 포함) null.
 */
export async function getOrgReport(
  date?: string,
  now = new Date(),
  version?: number,
): Promise<OrgReportView | null> {
  const refDate = date ?? lastElapsedMetricDay(now);
  if (version !== undefined && (!Number.isSafeInteger(version) || version < 1))
    return null;
  const snapshot =
    version === undefined
      ? await prisma.orgReportDaily.findUnique({
          where: { date: toDbDay(refDate) },
        })
      : await prisma.orgReportRevision.findUnique({
          where: { date_version: { date: toDbDay(refDate), version } },
        });
  if (version !== undefined && !snapshot) return null;
  if (snapshot) {
    const doc = parseOrgReportDocument(snapshot.report);
    if (doc) {
      return {
        doc,
        source: "snapshot",
        version: snapshot.version,
        generatedAt: snapshot.generatedAt,
      };
    }
    if (version !== undefined) return null;
    console.error(
      `[org-report] 스냅샷 파싱 실패(${refDate}, v${snapshot.version}) — 재계산으로 강등`,
    );
  }
  const built = await buildOrgReportForDate(refDate, { now });
  return built
    ? { doc: built.doc, source: "recomputed", version: null, generatedAt: null }
    : null;
}

export interface OrgReportDayExcerpt {
  date: string;
  version: number;
  ga4Dau: number;
  consoleIaaKrw: number | null;
  consoleIapKrw: number | null;
  highlightCount: number;
  lowlightCount: number;
  consoleLagDays: number | null;
  narrated: boolean;
  generatedAt: Date;
}

/** 발행된 날짜 목록(최신순, 발췌값만). 날짜 피커·목록 UI 용. */
export async function listOrgReportDays(
  limit = 60,
): Promise<OrgReportDayExcerpt[]> {
  const rows = await prisma.orgReportDaily.findMany({
    orderBy: { date: "desc" },
    take: limit,
    select: {
      date: true,
      version: true,
      ga4Dau: true,
      consoleIaaKrw: true,
      consoleIapKrw: true,
      highlightCount: true,
      lowlightCount: true,
      consoleLagDays: true,
      narrated: true,
      generatedAt: true,
    },
  });
  return rows.map((row) => ({ ...row, date: dbDay(row.date) }));
}

export interface OrgTrendPoint {
  date: string;
  ga4Dau: number | null;
  ga4NewUsers: number | null;
  adCompletions: number | null;
  dauAndroid: number | null;
  dauIos: number | null;
  dauWeb: number | null;
  /** 앱인토스 수집 종료(2026-12-24) 전 발행본에만 값이 있다. */
  consoleDau: number | null;
  consoleIaaKrw: number | null;
  consoleIapTrxKrw: number | null;
}

export interface TrendGa4Sums {
  dau: number | null;
  newUsers: number | null;
  adCompletions: number | null;
  dauAndroid: number | null;
  dauIos: number | null;
  dauWeb: number | null;
}

/**
 * 일별 합산 값을 endDate(포함) 기준 과거 days 일의 날짜 격자로 정렬한다(순수).
 * 수집이 없는 날은 null 로 남겨 차트가 선을 끊게 한다 — 0 으로 채우면 없던 날에도
 * 그 값이었다는 거짓을 만든다.
 */
export function alignTrendGrid(
  endDate: string,
  days: number,
  ga4ByDate: ReadonlyMap<string, TrendGa4Sums>,
  /**
   * 날짜별 GA4 관측/기대 수. 일부 앱만 수집된 날의 합계는 낮은 값이 아니라 "모르는
   * 값"이다. 그 날을 그대로 그리면 한 앱이 빠진 날이 포트폴리오 급감으로 보인다 —
   * 화면에서 보이던 들쭉날쭉함의 정체가 이것이다. 주지 않으면 기존 동작 그대로.
   */
  ga4CoverageByDate?: ReadonlyMap<
    string,
    { observed: number; expected: number }
  >,
): OrgTrendPoint[] {
  return metricDayWindow(endDate, days).map((key) => {
    const coverage = ga4CoverageByDate?.get(key);
    const partial = coverage != null && coverage.observed < coverage.expected;
    const ga4 = partial ? undefined : ga4ByDate.get(key);
    return {
      date: key,
      ga4Dau: ga4?.dau ?? null,
      ga4NewUsers: ga4?.newUsers ?? null,
      adCompletions: ga4?.adCompletions ?? null,
      dauAndroid: ga4?.dauAndroid ?? null,
      dauIos: ga4?.dauIos ?? null,
      dauWeb: ga4?.dauWeb ?? null,
      consoleDau: null,
      consoleIaaKrw: null,
      consoleIapTrxKrw: null,
    };
  });
}

/**
 * 추이 그래프용 Org 합산 시계열. endDate(포함)부터 과거 days 일을 날짜 격자로 정렬해
 * 수집이 없는 날은 null 로 남긴다(차트가 선을 끊는다). 원본 테이블을 읽으므로 GA4
 * 재집계가 반영된 최신 확정치다.
 *
 * 일부 앱만 수집된 날도 null 이다. 그 날의 합계는 낮은 값이 아니라 모르는 값이고,
 * 그대로 그리면 한 앱이 빠진 날이 포트폴리오 급감으로 보인다.
 */
export async function orgTrendSeries(
  endDate: string,
  days = 28,
  db: Prisma.TransactionClient = prisma,
): Promise<OrgTrendPoint[]> {
  const end = toDbDay(endDate);
  const range = { gte: toDbDay(metricDayWindow(endDate, days)[0]), lte: end };
  const ga4Rows = await db.appMetricDaily.groupBy({
      by: ["date"],
      where: { date: range, app: visibleAppWhere },
      _sum: {
        dau: true,
        newUsers: true,
        adCompletions: true,
        dauAndroid: true,
        dauIos: true,
        dauWeb: true,
      },
    });
  return alignTrendGrid(
    endDate,
    days,
    new Map(ga4Rows.map((row) => [dbDay(row.date), row._sum])),
    await ga4CoverageByDay(metricDayWindow(endDate, days), db),
  );
}

// ── 소급 재계산 ──────────────────────────────────────────────────────────

export interface RecomputeResult {
  from: string;
  to: string;
  recomputed: string[];
  /** 발행 기록이 있어 건너뛴 날. 그 날들은 정정(correctDailyReport)이 담당한다. */
  skippedPublished: string[];
  /** 원본 데이터가 전혀 없어 만들 문서가 없는 날. */
  skippedEmpty: string[];
}

/**
 * 과거 스냅샷을 현재 원본으로 다시 계산한다.
 *
 * 2026-08-30~09-11 발행분은 수집이 절반도 오기 전에 찍혀 실제의 1/3.6~1/6 로 남아
 * 있다. 그대로 두면 /report 추이선이 영원히 그 값을 그리고, 시계열을 보는 모든 판단이
 * 거기서 출발한다.
 *
 * 덮기 전에 발행됐던 수치를 superseded 에 남긴다 — 무엇이 발행됐고 무엇이 사실이었는지
 * 둘 다 남아야 이번 사고가 기록으로 남는다. 해설과 비용은 null 로 둔다. 과거 시점을
 * 복원할 수 없고, 수치가 바뀐 문서에 옛 해설을 이어 붙이는 것이 애초의 결함이었다.
 *
 * 발행 기록(published)이 있는 날은 건드리지 않는다. 그 날들은 Slack 메시지가 아직
 * 살아 있으므로 정정 경로가 메시지까지 함께 고쳐야 한다.
 */
export async function recomputeOrgReports(
  now: Date,
  range: { from: string; to: string },
): Promise<RecomputeResult> {
  const span = metricDaysBetween(range.to, range.from);
  if (span < 0) throw new Error("from 이 to 보다 뒤일 수 없습니다.");
  const days = metricDayWindow(range.to, span + 1);

  const result: RecomputeResult = {
    from: range.from,
    to: range.to,
    recomputed: [],
    skippedPublished: [],
    skippedEmpty: [],
  };

  for (const day of days) {
    const existing = await prisma.orgReportDaily.findUnique({
      where: { date: toDbDay(day) },
    });
    const previous = existing ? parseOrgReportDocument(existing.report) : null;
    if (previous?.published) {
      result.skippedPublished.push(day);
      continue;
    }
    const data = await collectHighlightData(now, day);
    Object.assign(data, {
      contextFacts: (await dailyReportContext(data.refDate)).contextFacts,
    });
    if (data.ga4Series.length === 0) {
      result.skippedEmpty.push(day);
      continue;
    }
    const doc = assembleOrgReportDocument({
      data,
      narrative: null,
      costs: null,
      origin: "recomputed",
      generatedAt: now,
      superseded: existing
        ? {
            ga4Dau: existing.ga4Dau,
            consoleIaaKrw: existing.consoleIaaKrw,
            generatedAt: existing.generatedAt.toISOString(),
            version: existing.version,
          }
        : null,
    });
    await saveOrgReport(previous ? keepConsoleFacts(previous, doc) : doc);
    result.recomputed.push(day);
  }
  return result;
}
