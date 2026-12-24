import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma } from "@prisma/client";
import { metricSourceInventory } from "./source-inventory";

const day = "2026-10-17";
async function inventory(source: string, cells: Array<{ state: string }>) {
  const app = { id: "qa-partial", slug: "happy-farm", displayName: "검증 앱", firebaseProject: null, ga4Dataset: null,
    aitWorkspaceId: 38345, aitMiniAppId: 31877, playPackage: null, iosBundle: null, configRevisions: [] };
  const db = {
    app: { findMany: async () => [app] },
    metricCollectionLedger: { findMany: async () => cells.map((cell, index) => ({ ...cell, appId: app.id, source, listingId: index, day: new Date(`${day}T00:00:00Z`) })) },
    sourceCollectionRun: { groupBy: async () => [], findFirst: async () => null },
    metricReportBatch: { findMany: async () => [] },
    $queryRaw: async () => [],
  } as unknown as Prisma.TransactionClient;
  return (await metricSourceInventory(day, db)).find((row) => row.source === source);
}

test("수집 실패는 일부 수집으로 바꾸지 않는다", async () => {
  const result = await inventory("ga4", [{ state: "failed" }]);
  assert.equal(result?.state, "failed");
  assert.equal(result?.dataThrough, null);
});
test("미도착을 0으로 만들지 않는다", async () => {
  const result = await inventory("ga4", [{ state: "not_landed" }]);
  assert.equal(result?.state, "not_landed");
  assert.equal(result?.dataThrough, null);
});
test("관측과 활동 0은 원래 상태와 기준일을 유지한다", async () => {
  for (const state of ["observed", "empty"]) {
    const result = await inventory("ga4", [{ state }]);
    assert.equal(result?.state, state);
    assert.equal(result?.dataThrough, day);
  }
});
test("수집을 끝낸 앱인토스는 원장에 실패가 남아 있어도 수집 현황에 나오지 않는다", async () => {
  assert.equal(await inventory("ait_console", [{ state: "failed" }]), undefined);
});
