import { metricDaysBetween } from "@/lib/analytics/metric-day";
import type { StreamEventCount } from "@/lib/ga4/event-counts";

// GA4는 이벤트가 하나도 없는 날의 일별 내보내기 테이블을 만들지 않는다. 테이블이 없다는
// 사실만으로는 지연인지 활동이 없는 날인지 알 수 없어, GA4 자체 집계의 이벤트 수를 함께 본다.
//
// 내보내기는 2026-11-01 이후 372건 중 371건이 72시간 안에 도착했다. 3일보다 최근인 날은
// 정상 지연일 수 있어 기다리고, 9일이 지난 날은 이미 알렸으므로 원장에만 남긴다.
export const MISSING_EXPORT_MIN_AGE = 3;
export const MISSING_EXPORT_MAX_AGE = 9;

/** 이벤트 유무를 물어볼 날(순수). 비어 있으면 GA4를 조회할 이유가 없다. */
export function exportDaysToVerify(end: string, notLanded: readonly string[]): string[] {
  return notLanded.filter((day) => {
    const age = metricDaysBetween(end, day);
    return age >= MISSING_EXPORT_MIN_AGE && age <= MISSING_EXPORT_MAX_AGE;
  });
}

/** 각 스트림의 연결일 다음 날부터 센다. 이력이 없으면 속성 연결일을 적용한다. */
export function eventsAfterExportLink(
  events: readonly StreamEventCount[],
  linkedDay: string | null,
  streamLinkedDays: ReadonlyMap<string, string> = new Map(),
): Map<string, number> {
  const totals = new Map<string, number>();
  for (const { day, streamId, count } of events) {
    const cutoff = streamLinkedDays.get(streamId) ?? linkedDay;
    if (cutoff === null || day > cutoff) totals.set(day, (totals.get(day) ?? 0) + count);
  }
  return totals;
}

/** 이벤트가 있었는데 내보내기 테이블이 없는 날만 고른다(순수). */
export function missingExportDays(days: readonly string[], eventCounts: ReadonlyMap<string, number>): string[] {
  return days.filter((day) => (eventCounts.get(day) ?? 0) > 0);
}

/**
 * 데이터셋이 아직 없는 것이 정상인가(순수). GA4는 첫 이벤트를 내보낼 때 데이터셋을 만든다.
 * 이벤트가 전혀 없거나 최근 3일 안에만 있으면 기다리는 상태이고, 그 전부터 있으면 실패다.
 */
export function datasetAbsenceExpected(end: string, eventCounts: ReadonlyMap<string, number>): boolean {
  return [...eventCounts].every(([day, count]) => count <= 0 || metricDaysBetween(end, day) < MISSING_EXPORT_MIN_AGE);
}

/** BigQuery가 데이터셋 자체를 찾지 못한 응답인가(순수). 테이블 부재나 권한 오류와 구분한다. */
export function isMissingDataset(error: unknown): boolean {
  return error instanceof Error && /Not found: Dataset\b/u.test(error.message);
}
