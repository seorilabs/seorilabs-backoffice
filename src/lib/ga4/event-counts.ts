import { BetaAnalyticsDataClient } from "@google-analytics/data";
import { ga4ServiceAccountCredentials } from "@/lib/ga4/credentials";
import { propertyIdFromDataset, type RealtimeResponseLike } from "@/lib/ga4/realtime";

// GA4 Data API의 일별 이벤트 수. 내보내기 테이블이 없는 날에 실제로 이벤트가 있었는지
// 확인할 때만 쓴다. 지표 값이나 활동 0의 근거로는 쓰지 않는다. 테이블은 있는데 Data API가
// 비어 있는 날도 실제로 있었다.

type EventCountRow = NonNullable<RealtimeResponseLike["rows"]>[number];

function readDailyEventCount(row: EventCountRow): { day: string; count: number } {
  const date = /^(\d{4})(\d{2})(\d{2})$/u.exec(row.dimensionValues?.[0]?.value ?? "");
  const count = Number(row.metricValues?.[0]?.value);
  if (!date || !Number.isFinite(count)) throw new Error("GA4 이벤트 수 응답 형식을 확인할 수 없습니다.");
  return { day: `${date[1]}-${date[2]}-${date[3]}`, count };
}

/** date 차원과 eventCount 응답을 달력일별 수로 바꾼다(순수). */
export function parseEventCounts(response: RealtimeResponseLike): Map<string, number> {
  return new Map((response.rows ?? []).map((row) => {
    const { day, count } = readDailyEventCount(row);
    return [day, count];
  }));
}

export interface StreamEventCount {
  day: string;
  streamId: string;
  count: number;
}

export function parseStreamEventCounts(response: RealtimeResponseLike & { rowCount?: number | null }): StreamEventCount[] {
  const rows = response.rows ?? [];
  if ((response.rowCount ?? 0) > rows.length) throw new Error("GA4 스트림 이벤트 집계 응답이 잘렸습니다.");
  return rows.map((row) => {
    const streamId = row.dimensionValues?.[1]?.value;
    if (!streamId) throw new Error("GA4 이벤트의 스트림을 확인할 수 없습니다.");
    return { ...readDailyEventCount(row), streamId };
  });
}

let client: BetaAnalyticsDataClient | null = null;

async function readEventReport(dataset: string, startDate: string, endDate: string, dimensions: string[]) {
  const propertyId = propertyIdFromDataset(dataset);
  if (!propertyId) throw new Error("GA4 데이터셋 이름에서 속성 ID를 찾을 수 없습니다.");
  client ??= new BetaAnalyticsDataClient({ credentials: ga4ServiceAccountCredentials() });
  const [response] = await client.runReport({
    property: `properties/${propertyId}`,
    dateRanges: [{ startDate, endDate }],
    dimensions: dimensions.map((name) => ({ name })),
    metrics: [{ name: "eventCount" }],
  }, { timeout: 30_000 });
  return response;
}

export async function queryEventCounts(dataset: string, startDate: string, endDate: string): Promise<Map<string, number>> {
  return parseEventCounts(await readEventReport(dataset, startDate, endDate, ["date"]));
}

export async function queryStreamEventCounts(dataset: string, startDate: string, endDate: string): Promise<StreamEventCount[]> {
  return parseStreamEventCounts(await readEventReport(dataset, startDate, endDate, ["date", "streamId"]));
}
