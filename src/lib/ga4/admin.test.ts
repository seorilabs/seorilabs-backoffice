import assert from "node:assert/strict";
import test from "node:test";
import { listGa4PropertyIds, queryDailyExportLink, readGa4PropertyStreams } from "./admin";

test("모든 페이지의 속성을 모으고 계정에 속성이 없어도 읽는다", async () => {
  const paths: string[] = [];
  const ids = await listGa4PropertyIds(async (path) => {
    paths.push(path);
    return path.includes("pageToken") ? { accountSummaries: [{ account: "accounts/2" }] }
      : { accountSummaries: [{ propertySummaries: [{ property: "properties/11" }, { property: "properties/12" }] }], nextPageToken: "a b" };
  });
  assert.deepEqual(ids, ["11", "12"]);
  assert.deepEqual(paths, ["/v1beta/accountSummaries?pageSize=200", "/v1beta/accountSummaries?pageSize=200&pageToken=a%20b"]);
});

test("스트림에서 패키지, 번들, 웹 호스트만 꺼내고 주소가 없는 웹 스트림은 건너뛴다", async () => {
  const streams = await readGa4PropertyStreams("11", async () => ({ dataStreams: [
    { type: "WEB_DATA_STREAM", webStreamData: { defaultUri: "https://slot-defense.seorilabs.com" } }, { type: "WEB_DATA_STREAM", webStreamData: { measurementId: "G-1" } },
    { type: "ANDROID_APP_DATA_STREAM", androidAppStreamData: { packageName: "com.seorilabs.slotdefense" } }, { type: "IOS_APP_DATA_STREAM", iosAppStreamData: { bundleId: "com.seorilabs.slot" } }] }));
  assert.deepEqual(streams, { propertyId: "11", applicationIds: ["com.seorilabs.slotdefense", "com.seorilabs.slot"], webHosts: ["slot-defense.seorilabs.com"] });
  assert.deepEqual((await readGa4PropertyStreams("12", async () => ({}))).webHosts, []);
});

test("일별 내보내기 연결의 한국 달력일과 같은 속성의 스트림을 읽는다", async () => {
  const name = "properties/11/bigQueryLinks/link";
  const link = (createTime: string, dailyExportEnabled = true) => ({
    name, createTime, dailyExportEnabled, exportStreams: ["properties/11/dataStreams/42", "properties/12/dataStreams/97"],
  });
  assert.deepEqual(await queryDailyExportLink("analytics_11", async () => ({ bigqueryLinks: [link("2026-12-16T15:12:24.234Z")] })), {
    name, linkedDay: "2026-12-17", streamIds: ["42"],
  });
  assert.equal(await queryDailyExportLink("analytics_11", async () => ({ bigqueryLinks: [link("2026-12-16T03:12:24Z", false)] })), null);
  assert.equal(await queryDailyExportLink("analytics_11", async () => ({})), null);
  await assert.rejects(queryDailyExportLink("other", async () => ({})));
});
