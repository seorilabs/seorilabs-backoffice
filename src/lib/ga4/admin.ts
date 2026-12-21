import { GoogleAuth } from "google-auth-library";
import { z } from "zod";
import { fetchReadWithRetry } from "@/lib/analytics/providers/read-retry";
import { metricDayOf } from "@/lib/analytics/metric-day";
import { ga4ServiceAccountCredentials } from "@/lib/ga4/credentials";
import { propertyIdFromDataset } from "@/lib/ga4/realtime";

// GA4 관리 API의 조회 전용 경계. 속성 목록, 스트림, BigQuery 내보내기 연결만 읽는다.
const BASE = "https://analyticsadmin.googleapis.com";

export interface Ga4PropertyStreams {
  propertyId: string;
  /** Android 패키지와 iOS 번들. */
  applicationIds: string[];
  webHosts: string[];
}

export type Ga4AdminRequest = (path: string) => Promise<unknown>;

let auth: GoogleAuth | null = null;
const adminRequest: Ga4AdminRequest = async (path) => {
  auth ??= new GoogleAuth({ credentials: ga4ServiceAccountCredentials(), scopes: ["https://www.googleapis.com/auth/analytics.readonly"] });
  const response = await fetchReadWithRetry(`${BASE}${path}`, { headers: { Authorization: `Bearer ${await auth.getAccessToken()}` } }, { budgetMs: 45_000 });
  if (!response.ok) throw new Error(`GA4_ADMIN_HTTP_${response.status}`);
  return response.json();
};

async function pages<T>(path: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>, request: Ga4AdminRequest): Promise<T[]> {
  const result: T[] = [];
  let token: string | undefined;
  do {
    const body = await request(`${path}?pageSize=200${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`);
    result.push(schema.parse(body));
    token = z.object({ nextPageToken: z.string().optional() }).parse(body).nextPageToken || undefined;
  } while (token);
  return result;
}

const summarySchema = z.object({ accountSummaries: z.array(z.object({ propertySummaries: z.array(z.object({ property: z.string().regex(/^properties\/\d+$/u) })).default([]) })).default([]) });

/** 수집 계정이 볼 수 있는 모든 GA4 속성 ID. */
export async function listGa4PropertyIds(request: Ga4AdminRequest = adminRequest): Promise<string[]> {
  return (await pages("/v1beta/accountSummaries", summarySchema, request))
    .flatMap((page) => page.accountSummaries.flatMap((account) => account.propertySummaries.map((row) => row.property.slice("properties/".length))));
}

const streamSchema = z.object({ dataStreams: z.array(z.object({
  androidAppStreamData: z.object({ packageName: z.string().optional() }).optional(),
  iosAppStreamData: z.object({ bundleId: z.string().optional() }).optional(),
  webStreamData: z.object({ defaultUri: z.string().optional() }).optional(),
})).default([]) });

export async function readGa4PropertyStreams(propertyId: string, request: Ga4AdminRequest = adminRequest): Promise<Ga4PropertyStreams> {
  const streams = (await pages(`/v1beta/properties/${propertyId}/dataStreams`, streamSchema, request)).flatMap((page) => page.dataStreams);
  return {
    propertyId,
    applicationIds: streams.flatMap((row) => row.androidAppStreamData?.packageName ?? row.iosAppStreamData?.bundleId ?? []),
    webHosts: streams.flatMap((row) => {
      const uri = row.webStreamData?.defaultUri;
      return uri && URL.canParse(uri) ? [new URL(uri).hostname] : [];
    }),
  };
}

const linkSchema = z.object({
  bigqueryLinks: z.array(z.object({
    name: z.string().min(1),
    createTime: z.string().datetime({ offset: true }),
    dailyExportEnabled: z.boolean().default(false),
    exportStreams: z.array(z.string()).default([]),
  })).default([]),
});

export interface DailyExportLink {
  name: string;
  linkedDay: string;
  streamIds: string[];
}

export async function queryDailyExportLink(dataset: string, request: Ga4AdminRequest = adminRequest): Promise<DailyExportLink | null> {
  const propertyId = propertyIdFromDataset(dataset);
  if (!propertyId) throw new Error("GA4 데이터셋 이름에서 속성 ID를 찾을 수 없습니다.");
  const links = (await pages(`/v1alpha/properties/${propertyId}/bigQueryLinks`, linkSchema, request))
    .flatMap((page) => page.bigqueryLinks).filter((link) => link.dailyExportEnabled);
  const link = links.sort((a, b) => Date.parse(a.createTime) - Date.parse(b.createTime))[0];
  if (!link) return null;
  const streamPrefix = `properties/${propertyId}/dataStreams/`;
  return {
    name: link.name,
    linkedDay: metricDayOf(new Date(link.createTime)),
    streamIds: link.exportStreams.filter((name) => name.startsWith(streamPrefix)).map((name) => name.slice(streamPrefix.length)),
  };
}
