import { recordCollectionIssue } from "@/lib/notifications/collection-issues";
import { miniAppsMissingFromListings } from "../connection-gaps";
import { AIT_LISTINGS } from "../ait-apps";
import { metricDayOf } from "../metric-day";
import { consoleErrorCode } from "./oauth";
import type { ConsoleMiniApp, McpConsoleMetricsSource } from "./source";

export const CONSOLE_CONNECTION_JOB = "backoffice-ait-console-connections";

/** 저장된 지표가 없는 리스팅은 콘솔의 첫 출시일부터 수집한다(순수). */
export function listingLaunchDays(miniApps: readonly ConsoleMiniApp[]): Record<string, string> {
  return Object.fromEntries(AIT_LISTINGS.flatMap((listing) => {
    const day = miniApps.find((miniApp) => miniApp.miniAppId === listing.miniAppId)?.firstReleaseDay;
    return day ? [[`${listing.appSlug}#${listing.miniAppId}`, day]] : [];
  }));
}

/**
 * 콘솔에서 운영 중인데 수집 목록에 없는 미니앱을 알리고, 목록에 있는 앱의 첫 출시일을 돌려준다.
 * 목록 조회가 실패해도 자료가 저장된 앱의 지표 수집은 계속하고, 첫 수집 전인 앱은 다음 회차로 미룬다.
 */
export async function checkConsoleListings(source: Pick<McpConsoleMetricsSource, "listMiniApps">, runId: string, now: Date): Promise<Record<string, string>> {
  let miniApps: ConsoleMiniApp[] = [];
  let items: string[];
  let failed = false;
  try {
    miniApps = await source.listMiniApps();
    items = miniAppsMissingFromListings(miniApps).map((miniApp) => `${miniApp.title}(${miniApp.miniAppId}): 수집 목록에 없음`);
  } catch (error) {
    failed = true;
    items = [`미니앱 목록 확인 실패(${consoleErrorCode(error)})`];
  }
  await recordCollectionIssue({ job: CONSOLE_CONNECTION_JOB, runId, at: now, failed: items.length > 0,
    target: "앱인토스 앱 연결", items, period: metricDayOf(now),
    cause: failed ? "콘솔의 미니앱 목록을 조회하지 못해 빠진 앱이 있는지 알 수 없음" : "콘솔에서 운영 중이지만 백오피스 수집 목록에 없음",
    action: failed ? "실행 로그와 콘솔 연결을 확인하세요." : "src/lib/analytics/ait-apps.ts의 수집 목록에 추가해 배포하거나, 수집하지 않을 앱이면 제외 목록에 넣으세요." });
  return listingLaunchDays(miniApps);
}
