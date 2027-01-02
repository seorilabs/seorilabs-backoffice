import assert from "node:assert/strict";
import { prisma } from "@/lib/prisma";
import { checkMetricConnections, checkStoreReportConnections, METRIC_CONNECTION_JOB, STORE_REPORT_CONNECTION_JOB } from "@/lib/core/metric-connection-check";
import { toDbDay } from "@/lib/analytics/metric-day";

// 앱 설정, 스토어 관측, 장애 저장은 격리 MySQL을 쓰고 GA4 조회만 대신한다.
const now = new Date("2026-12-16T01:00:00Z");

async function main() {
  const url = new URL(process.env.DATABASE_URL ?? "");
  assert.ok(["127.0.0.1", "localhost"].includes(url.hostname) && /qa|test/i.test(url.pathname), "localhost의 격리 QA DB가 필요합니다.");
  const suffix = Date.now();
  const create = (name: string, data: { status?: "ACTIVE" | "PAUSED" | "DEPRECATED"; iosBundle?: string; playPackage?: string } = {}) => prisma.app.create({ data: {
    slug: `qa-${name}-${suffix}`, displayName: "연결 검수", repoFullName: `qa/${name}-${suffix}`, type: "GAME", engine: "GODOT", marketTargets: [], ...data } });
  const activate = async (appId: string, revision: number, payload: object) => {
    await prisma.configRevision.updateMany({ where: { appId, status: "ACTIVE" }, data: { status: "SUPERSEDED" } });
    await prisma.configRevision.create({ data: { appId, revision, status: "ACTIVE", payload: { schemaVersion: 1, markets: [], ...payload }, payloadHash: "0".repeat(64), createdBy: "qa", idempotencyKey: `qa-${appId}-${revision}` } });
  };
  const observe = (appId: string, day: string) => prisma.marketObservation.create({ data: { appId, kind: "category_rank", target: "app-store:6014", country: "kr", day: toDbDay(day), value: { rank: null }, sourceUrl: "https://example.invalid" } });
  const game = await create("game", { iosBundle: `com.qa.game${suffix}` });
  const paused = await create("paused", { status: "PAUSED", iosBundle: `com.qa.paused${suffix}` });
  const quiet = await create("quiet", { iosBundle: `com.qa.quiet${suffix}` });
  const properties: Record<string, string> = { "101": game.iosBundle!, "102": paused.iosBundle!, "103": quiet.iosBundle! };
  const ports = {
    listGa4PropertyIds: async () => Object.keys(properties),
    readGa4PropertyStreams: async (propertyId: string) => ({ propertyId, applicationIds: [properties[propertyId]], webHosts: [] }),
    queryEventCounts: async (dataset: string) => new Map([["2026-12-10", dataset === "analytics_103" ? 0 : 5]]),
  };
  let sequence = 0;
  const check = async (over: Partial<typeof ports> = {}) => {
    // 장애는 앞선 복구보다 늦은 관측만 다시 연다.
    const at = new Date(now.getTime() + ++sequence * 60_000);
    const result = await checkMetricConnections(at, `qa-${suffix}-${sequence}`, { ...ports, ...over });
    const incident = await prisma.operationalIncident.findFirst({ where: { source: "collection", kind: METRIC_CONNECTION_JOB }, orderBy: { firstDetectedAt: "desc" } });
    return { ...result, status: incident?.status ?? null, evidence: JSON.stringify(incident?.evidence ?? null) };
  };

  const unknown = await check();
  assert.deepEqual(unknown.unverified, ["App Store 공개 여부 확인 실패"], "스토어 관측이 전혀 없으면 정상으로 보지 않습니다.");
  assert.equal(unknown.status, "OPEN");

  await observe(game.id, "2026-12-15"); await observe(paused.id, "2026-12-15"); await observe(quiet.id, "2026-12-01");
  const missing = await check();
  assert.deepEqual(missing.gaps, [`${game.slug}: GA4 연결 없음(속성 101)`, `${game.slug}: App Store 분석 연결 없음`]);
  assert.deepEqual(missing.unverified, []); assert.match(missing.evidence, /속성 101/u);

  const source = { id: "apple-analytics-primary", source: "apple-analytics", enabled: true, timeZone: "UTC", accountId: "69a6de86-a179-47e3-e053-5b8c7c11a4d1", resourceId: "6820105088", credentialId: "shared/apple/app-store-connect-uploader" };
  await activate(game.id, 1, { ga4: { enabled: true, projectId: "qa-fixture", datasetId: "analytics_101" }, analyticsSources: [{ ...source, enabled: false }] });
  assert.deepEqual((await check()).gaps, [`${game.slug}: App Store 분석 연결 없음`], "중지한 연결은 연결로 보지 않습니다.");

  await activate(game.id, 2, { ga4: { enabled: false, projectId: "qa-fixture", datasetId: "analytics_101" }, analyticsSources: [source] });
  const connected = await check();
  assert.deepEqual(connected.gaps, [], "운영자가 끈 GA4는 누락이 아닙니다."); assert.equal(connected.status, "RECOVERED");

  const failed = await check({ listGa4PropertyIds: async () => { throw new Error("GA4_ADMIN_HTTP_403"); } });
  assert.deepEqual(failed.unverified, ["GA4 속성 확인 실패"]); assert.equal(failed.status, "OPEN");
  const invisible = await check({ listGa4PropertyIds: async () => [] });
  assert.deepEqual(invisible.unverified, ["GA4 속성 확인 실패"], "속성이 하나도 보이지 않으면 누락 없음으로 보지 않습니다.");

  const store = await create("store", { playPackage: `com.qa.store${suffix}` });
  const admobAppId = "ca-app-pub-1111111111111111~2222222222", studio = "pubsite_prod_5340180901630471060";
  const asked: string[][] = [];
  const storePorts = {
    listPlayInstallPackages: async (bucket: string, months: readonly string[]) => { asked.push([...months]); return bucket === studio ? [store.playPackage!, "com.qa.unregistered"] : ["com.qa.unmanaged"]; },
    listAdmobPublisherIds: async () => ["pub-1111111111111111"],
    listAdmobApps: async () => [{ appId: admobAppId, platform: "ANDROID" as const, linkedAppInfo: { appStoreId: store.playPackage! } }],
  };
  const checkStore = async (over: Partial<typeof storePorts> = {}, at = new Date(now.getTime() + ++sequence * 60_000)) => {
    const result = await checkStoreReportConnections(at, `qa-store-${suffix}-${sequence}`, { ...storePorts, ...over });
    const incident = await prisma.operationalIncident.findFirst({ where: { source: "collection", kind: STORE_REPORT_CONNECTION_JOB }, orderBy: { firstDetectedAt: "desc" } });
    return { ...result, status: incident?.status ?? null };
  };
  const storeGaps = await checkStore();
  assert.deepEqual(storeGaps.gaps, [`${store.slug}: Google Play 설치 연결 없음(${studio})`, "com.qa.unregistered: Seorilabs Studio 계정에 있는데 백오피스에 등록되지 않음", `${store.slug}: AdMob Android 연결 없음(${admobAppId})`]);
  assert.equal(storeGaps.status, "OPEN"); assert.deepEqual(asked[0], ["202612", "202611"]);

  await activate(store.id, 1, {
    ads: { provider: "admob", publisherId: "pub-1111111111111111", catalogLogicalId: `app/${store.slug}/admob/public-identifiers`, platforms: [{ platform: "android", applicationId: store.playPackage, admobAppId, placements: [{ key: "banner", format: "banner", adUnitId: "ca-app-pub-1111111111111111/3333333333" }] }] },
    analyticsSources: [
      { id: "play-reports-primary", source: "play-reports", enabled: true, timeZone: "America/Los_Angeles", accountId: studio, resourceId: store.playPackage, credentialId: "shared/google-play/publisher" },
      { id: "admob-android", source: "admob", enabled: true, timeZone: "Asia/Seoul", accountId: "pub-1111111111111111", resourceId: admobAppId, credentialId: "shared/admob/reporting" },
    ] });
  const onlyStore = { listPlayInstallPackages: async () => [store.playPackage!] };
  const storeConnected = await checkStore(onlyStore);
  assert.deepEqual(storeConnected.gaps, []); assert.equal(storeConnected.status, "RECOVERED");
  const storeFailed = await checkStore({ listPlayInstallPackages: async (bucket: string) => { if (bucket === studio) throw new Error("403"); return [store.playPackage!]; }, listAdmobPublisherIds: async () => [] });
  assert.deepEqual(storeFailed.unverified, ["Google Play 보고서 목록 확인 실패(Seorilabs Studio)", "AdMob 앱 목록 확인 실패"]);
  assert.equal(storeFailed.status, "OPEN");
  const quietAccount = await checkStore({ listPlayInstallPackages: async (bucket: string) => bucket === studio ? [store.playPackage!] : [] });
  assert.deepEqual(quietAccount.unverified, [], "설치가 없는 계정은 장애가 아닙니다."); assert.equal(quietAccount.status, "RECOVERED");
  assert.deepEqual((await checkStore({ listPlayInstallPackages: async () => [] })).unverified, ["Google Play 설치 보고서가 어느 계정에도 없음"]);
  console.log(JSON.stringify({ ok: true, cases: sequence, fixtureOnly: true }));
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
