import { z } from "zod";

const appSchema = z
  .object({
    trackId: z.number().int().positive(),
    bundleId: z.string().optional(),
    trackName: z.string().max(300),
    version: z.string().optional(),
    averageUserRating: z.number().min(0).max(5).optional(),
    userRatingCount: z.number().int().nonnegative().optional(),
    currentVersionReleaseDate: z.string().optional(),
    description: z.string().optional(),
  })
  .passthrough();
export type PublicApp = z.infer<typeof appSchema>;
export function parseAppleApps(input: unknown): PublicApp[] {
  return z.object({ results: z.array(appSchema).max(200) }).parse(input).results;
}
export function keywordRank(results: Array<{ trackId: number }>, appId: number): number | null {
  const index = results.findIndex((result) => result.trackId === appId);
  return index < 0 ? null : index + 1;
}
export function significantRankChange(previous: number | null, current: number | null): boolean {
  return (
    previous !== current &&
    (previous === null || current === null || Math.abs(previous - current) >= 5)
  );
}
/** 검색 결과 순서 변화를 사람 말로. null 은 200개 결과 안에 없음(권외)이다. */
export function describeRankChange(
  previous: number | null,
  current: number | null,
): { direction: "상승" | "하락" | "진입" | "이탈" | "변동 없음"; text: string } {
  const show = (rank: number | null) => (rank === null ? "200위 밖" : `${rank}위`);
  const range = `${show(previous)} → ${show(current)}`;
  if (previous === current) return { direction: "변동 없음", text: range };
  if (previous === null) return { direction: "진입", text: `${range} (검색 결과에 새로 들어옴)` };
  if (current === null) return { direction: "이탈", text: `${range} (검색 결과에서 사라짐)` };
  const steps = Math.abs(previous - current);
  const direction = current < previous ? "상승" : "하락";
  return { direction, text: `${range} (${steps}계단 ${direction})` };
}
export async function boundedText(response: Response, maxBytes = 2 * 1024 * 1024): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  let size = 0;
  const parts: Uint8Array[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) throw new Error("SOURCE_RESPONSE_TOO_LARGE");
      parts.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(parts).toString("utf8");
}
export function createApplePublicClient(
  input: { fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void> } = {},
) {
  const impl = input.fetchImpl ?? fetch;
  const sleep = input.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let lastRequest = 0;
  const request = async (url: URL, maxBytes = 2 * 1024 * 1024): Promise<PublicApp[]> => {
    for (let attempt = 0; ; attempt++) {
      await sleep(Math.max(0, 3500 - (Date.now() - lastRequest)));
      lastRequest = Date.now();
      let response: Response;
      try {
        response = await impl(url, { signal: AbortSignal.timeout(15_000), redirect: "error" });
      } catch {
        if (attempt >= 3) throw new Error("Apple Search timeout or network failure");
        await sleep([5000, 15000, 45000][attempt]);
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        if ([429, 500, 502, 503, 504].includes(response.status) && attempt < 3) {
          await sleep([5000, 15000, 45000][attempt]);
          continue;
        }
        throw new Error(`Apple Search HTTP ${response.status}`);
      }
      return parseAppleApps(JSON.parse(await boundedText(response, maxBytes)));
    }
  };
  return {
    lookup: (identity: { bundleId: string } | { id: string }, country: string) => {
      const url = new URL("https://itunes.apple.com/lookup");
      url.searchParams.set("country", country);
      url.searchParams.set("entity", "software");
      for (const [key, value] of Object.entries(identity)) url.searchParams.set(key, value);
      return request(url);
    },
    search: (term: string, country: string) => {
      const url = new URL("https://itunes.apple.com/search");
      for (const [key, value] of Object.entries({
        term,
        country,
        entity: "software",
        limit: "200",
      }))
        url.searchParams.set(key, value);
      // 검색 200개에는 앱 설명·이미지 URL도 포함되어 정상 응답이 2MiB를 넘는다.
      return request(url, 8 * 1024 * 1024);
    },
  };
}
