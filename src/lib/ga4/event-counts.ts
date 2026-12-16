import { BetaAnalyticsDataClient } from "@google-analytics/data";
import { ga4ServiceAccountCredentials } from "@/lib/ga4/credentials";
import { propertyIdFromDataset, type RealtimeResponseLike } from "@/lib/ga4/realtime";

// GA4 Data API의 일별 이벤트 수. 내보내기 테이블이 없는 날에 실제로 이벤트가 있었는지
// 확인할 때만 쓴다. 지표 값이나 활동 0의 근거로는 쓰지 않는다. 테이블은 있는데 Data API가
// 비어 있는 날도 실제로 있었다.

/** date 차원과 eventCount 응답을 달력일별 수로 바꾼다(순수). */
export function parseEventCounts(response: RealtimeResponseLike): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of response.rows ?? []) {
    const date = /^(\d{4})(\d{2})(\d{2})$/u.exec(row.dimensionValues?.[0]?.value ?? "");
    const count = Number(row.metricValues?.[0]?.value);
    if (!date || !Number.isFinite(count)) throw new Error("GA4 이벤트 수 응답 형식을 확인할 수 없습니다.");
    counts.set(`${date[1]}-${date[2]}-${date[3]}`, count);
  }
  return counts;
}

let client: BetaAnalyticsDataClient | null = null;

export async function queryEventCounts(dataset: string, startDate: string, endDate: string): Promise<Map<string, number>> {
  const propertyId = propertyIdFromDataset(dataset);
  if (!propertyId) throw new Error("GA4 데이터셋 이름에서 속성 ID를 찾을 수 없습니다.");
  client ??= new BetaAnalyticsDataClient({ credentials: ga4ServiceAccountCredentials() });
  const [response] = await client.runReport({
    property: `properties/${propertyId}`,
    dateRanges: [{ startDate, endDate }],
    dimensions: [{ name: "date" }],
    metrics: [{ name: "eventCount" }],
  }, { timeout: 30_000 });
  return parseEventCounts(response);
}
