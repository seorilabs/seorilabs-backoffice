import assert from "node:assert/strict";
import test from "node:test";

test("예전 설정에 공지 항목이 남아 있어도 나머지만 수집하고 공지 주소는 부르지 않는다", async () => {
  const runtime = globalThis as unknown as { prisma: unknown };
  const previous = runtime.prisma, originalFetch = globalThis.fetch;
  const requested: string[] = [], runs: string[] = [], saved: string[] = [];
  runtime.prisma = {
    app: { findMany: async () => [{ id: "legacy", displayName: "테스트", iosBundle: "test.bundle",
      configRevisions: [{ payload: { schemaVersion: 1, markets: [], monitoring: {
        enabled: true, keywords: [], countries: ["kr"], competitorAppIds: [],
        officialFeeds: ["apple-news", "android-developers", "toss-developers"], checkSupportLinks: false,
      } } }] }] },
    sourceCollectionRun: {
      create: async ({ data }: { data: { source: string } }) => { runs.push(data.source); return { id: "run" }; },
      findUnique: async () => null,
      update: async () => ({}),
    },
    marketObservation: {
      findFirst: async () => null,
      upsert: async ({ create }: { create: { kind: string } }) => { saved.push(create.kind); return {}; },
    },
  };
  globalThis.fetch = async (url) => {
    requested.push(new URL(String(url)).hostname);
    return Response.json({ results: [{ trackId: 8, bundleId: "test.bundle", trackName: "Sample" }] });
  };
  try {
    const { collectMarketFeedback } = await import("./collector");
    assert.deepEqual(await collectMarketFeedback(new Date("2026-12-25T12:20:00Z")), { collected: 1, failed: 0 });
  } finally {
    runtime.prisma = previous;
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(requested, ["itunes.apple.com"]);
  assert.deepEqual(runs, ["apple-public-lookup"]);
  assert.deepEqual(saved, ["rating"]);
});
