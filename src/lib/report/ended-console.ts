import type { OrgReportDocument } from "@/lib/core/org-report-schema";

// 앱인토스 콘솔 지표는 2026-12-24에 수집을 끝냈다. 새 보고서는 앱인토스를 싣지 않지만,
// 저장된 과거 보고서는 계속 읽고 최근 8일은 매일 밤 다시 계산하므로 두 문서 사이의 규칙을 여기 둔다.

/** 저장된 과거 문서와 형식을 맞추려고 칸은 남기고 값은 비운다. */
export const NO_CONSOLE = {
  summary: { iaaKrw: null, iaaPrevKrw: null, iapTrxKrw: null, iapSettlementKrw: null, payingUsers: null, listings: 0 },
  meta: { refDate: null, lagDays: null, listings: 0, onRefDate: 0, missing: [] },
} satisfies { summary: OrgReportDocument["summary"]["console"]; meta: OrgReportDocument["consoleMeta"] };

/** 수집을 끝내기 전에 발행해 앱인토스 자료를 담은 보고서인가. */
export const hasConsole = (doc: OrgReportDocument) => doc.consoleMeta.listings > 0;
export const isConsoleSource = (row: { source: string }) => row.source === "ait_console";
const isConsoleMovement = (row: { metricKey: string }) => row.metricKey.startsWith("console_");

/**
 * 저장된 보고서를 다시 계산할 때 그 문서의 앱인토스 값을 그대로 옮긴다.
 * 옮기지 않으면 값이 사라진 것을 정정으로 보고 최근 발행본을 한꺼번에 다시 보낸다.
 */
export function keepConsoleFacts(stored: OrgReportDocument, next: OrgReportDocument): OrgReportDocument {
  const listings = new Map(stored.apps.map((app) => [app.slug, app.listings]));
  const trend = new Map(stored.edition?.trend.map((point) => [point.date, point]));
  const revenue = ({ iaaKrw, iapTrxKrw }: OrgReportDocument["segments"]["game"]) => ({ iaaKrw, iapTrxKrw });
  return {
    ...next,
    summary: { ...next.summary, console: stored.summary.console },
    segments: {
      game: { ...next.segments.game, ...revenue(stored.segments.game) },
      app: { ...next.segments.app, ...revenue(stored.segments.app) },
    },
    apps: next.apps.map((app) => ({ ...app, listings: listings.get(app.slug) ?? [] })),
    movements: [...next.movements, ...stored.movements.filter(isConsoleMovement)],
    referrers: stored.referrers,
    consoleMeta: stored.consoleMeta,
    ...(next.edition ? { edition: {
      ...next.edition,
      sources: [...next.edition.sources, ...(stored.edition?.sources.filter(isConsoleSource) ?? [])],
      trend: next.edition.trend.map((point) => {
        const { consoleDau = null, consoleIaaKrw = null, consoleIapTrxKrw = null } = trend.get(point.date) ?? {};
        return { ...point, consoleDau, consoleIaaKrw, consoleIapTrxKrw };
      }),
    } } : {}),
  };
}
