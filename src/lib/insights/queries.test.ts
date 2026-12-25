import assert from "node:assert/strict";
import test from "node:test";

let apps: unknown[] = [];
let runs: Array<{ source: string }> = [];
(globalThis as unknown as { prisma: unknown }).prisma = {
  app: { findMany: async () => apps },
  sourceCollectionRun: {
    findMany: async ({ where }: { where: { source: { notIn: string[] } } }) =>
      runs.filter((run) => !where.source.notIn.includes(run.source)),
  },
  metricCollectionLedger: { findMany: async () => [] },
};
const base = { slug: "health-fixture", displayName: "테스트", status: "ACTIVE", currentStage: "PLANNING",
  marketTargets: [], playPackage: null, iosBundle: null, firebaseProject: null, ga4Dataset: null, configRevisions: [] };

test("기획 단계의 활성 앱도 리뷰 수집이 없으면 미착지로 표시한다", async () => {
  const app = { ...base, id: "planning", marketTargets: ["PLAY", "APPSTORE"], playPackage: "test.package", iosBundle: "test.bundle" };
  apps = [app, { ...app, id: "paused", status: "PAUSED" }];
  const { sourceHealth } = await import("./queries");
  const { rows } = await sourceHealth();
  const reviews = rows.filter((row) => row.source.startsWith("reviews:"));
  assert.equal(reviews.length, 4);
  assert.deepEqual(reviews.filter((row) => row.appId === "planning").map((row) => row.state), ["not_landed", "not_landed"]);
  assert.deepEqual(reviews.filter((row) => row.appId === "paused").map((row) => row.state), ["not_applicable", "not_applicable"]);
});

test("끝난 공지 수집은 지난 실패와 예전 설정이 있어도 상태 화면에 내지 않는다", async () => {
  apps = [{ ...base, id: "legacy", configRevisions: [{ payload: { schemaVersion: 1, markets: [], monitoring: {
    enabled: true, keywords: [], countries: ["kr"], competitorAppIds: ["990002"],
    officialFeeds: ["android-developers"], checkSupportLinks: false } } }] }];
  const failed = { id: "run", appId: null, status: "failed", startedAt: new Date(), dataThrough: null, errorCode: "SOURCE_COLLECTION_FAILED" };
  runs = [{ ...failed, source: "official-policy-feed", target: "android-developers" } as { source: string },
    { ...failed, source: "apple-competitor", target: "990002:kr" } as { source: string }];
  const { sourceHealth } = await import("./queries");
  const { rows } = await sourceHealth();
  assert.deepEqual(rows.filter((row) => row.source === "official-policy-feed"), []);
  assert.deepEqual(rows.filter((row) => row.source === "apple-competitor").map((row) => row.state), ["failed"]);
});
