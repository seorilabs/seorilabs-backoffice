import { createFixtureOAuth } from "./console-metrics/oauth-fixture";
import assert from "node:assert/strict";
import { PrismaClient, type App } from "@prisma/client";
import { AIT_LISTINGS } from "../src/lib/analytics/ait-apps";
import { prisma } from "../src/lib/prisma";
import { createConsoleReader } from "../src/lib/analytics/console-sync/client";

import { CONSOLE_CONNECTION_JOB, checkConsoleListings } from "../src/lib/analytics/console-sync/listing-check";
import { collectConsoleMetrics, withConsoleCollectionLock } from "../src/lib/analytics/console-sync/collect";
import { McpConsoleMetricsSource } from "../src/lib/analytics/console-sync/source";
import { startConsoleFixture } from "./console-metrics/fixture-server";
import { ingestConsoleMetrics, getConsoleSyncStatus } from "../src/lib/core/console-metrics-collect";
import { recordObservations } from "../src/lib/analytics/coverage";
const url = new URL(process.env.DATABASE_URL ?? "");
if (url.hostname !== "127.0.0.1" || url.port !== (process.env.CONSOLE_QA_DB_PORT ?? "33319") || url.pathname !== "/backoffice_console_qa") throw new Error("ISOLATED_DATABASE_REQUIRED");
async function main() {
  const apps: App[] = [];
  for (const listing of AIT_LISTINGS) {
    if (apps.some((app) => app.slug === listing.appSlug)) continue;
    apps.push(await prisma.app.create({ data: { slug: listing.appSlug, displayName: "격리 지표 QA", repoFullName: `qa/${listing.appSlug}`, type: "GAME", engine: "GODOT", marketTargets: ["ait"], aitWorkspaceId: 38345, aitMiniAppId: listing.miniAppId } }));
  }
  const app = apps.find((app) => app.slug === "lizard-tycoon")!;
  const fixture = await startConsoleFixture(); const now = new Date("2026-10-12T01:00:00Z");
  const listed = AIT_LISTINGS.map((listing) => ({ miniAppId: listing.miniAppId, title: listing.label, miniAppStatus: "LIVE", firstReleaseDate: [2026, 10, 10] }));
  const connectionIncident = () => prisma.operationalIncident.findFirst({ where: { kind: CONSOLE_CONNECTION_JOB }, orderBy: { firstDetectedAt: "desc" } });
  const credential = { credentialId: "shared/apps-in-toss/console-oauth" as const, clientId: "mcp-gateway" as const, refreshToken: "fixture-refresh" };
  const other = new PrismaClient();
  let reader: Awaited<ReturnType<typeof createConsoleReader>> | undefined;
  try {
    const result = await withConsoleCollectionLock(async () => {
      // 다른 DB 연결의 동일 잠금은 OAuth 호출 전에 실패해야 한다.
      const rows = await other.$queryRaw<Array<{ acquired: number | bigint }>>`SELECT GET_LOCK('backoffice:ait-console-collect', 0) AS acquired`;
      assert.equal(Number(rows[0].acquired), 0);
      reader = await createConsoleReader(await createFixtureOAuth(credential, fixture.fetcher));
      const source = new McpConsoleMetricsSource(reader); await source.verifyWorkspace(); fixture.state.rateLimits = 1;
      const blocked = await collectConsoleMetrics(source, now);
      assert.equal(blocked.state, "partial"); assert.equal(blocked.results.length, 0); assert.equal(blocked.blocked.length, AIT_LISTINGS.length);
      // 목록 조회 실패는 알리되 출시일을 만들어내지 않는다.
      fixture.state.failListings = true;
      assert.deepEqual(await checkConsoleListings(source, "listing-1", now), {});
      assert.match(JSON.stringify((await connectionIncident())?.evidence), /목록 확인 실패/u);
      fixture.state.failListings = false;
      fixture.state.miniApps = [...listed, { miniAppId: 999001, title: "새 게임", miniAppStatus: "LIVE", firstReleaseDate: [2026, 10, 9] }];
      await checkConsoleListings(source, "listing-2", now);
      const missing = await connectionIncident();
      assert.equal(missing?.status, "OPEN"); assert.match(JSON.stringify(missing?.evidence), /새 게임\(999001\)/u);
      fixture.state.miniApps = listed;
      const launches = await checkConsoleListings(source, "listing-3", now);
      assert.equal((await connectionIncident())?.status, "RECOVERED");
      return collectConsoleMetrics(source, now, launches);
    });
    assert.ok("results" in result); assert.equal(result.results.find((r) => r.window.slug === app.slug)?.upserts, 2);
    assert.equal(result.readback.apps.find((a) => a.slug === app.slug)?.lastDate, "2026-10-11");
    assert.equal(result.state, "complete"); assert.equal(result.blocked.length, 0);
    assert.equal(result.readback.apps.length, AIT_LISTINGS.length); assert.ok(result.readback.apps.every((a) => a.lastDate === "2026-10-11"));
    assert.equal(new Set(result.results.map((r) => `${r.window.slug}#${r.window.miniAppId}`)).size, AIT_LISTINGS.length);
    const before = await prisma.appConsoleMetricDaily.findMany({ where: { appId: app.id }, orderBy: { date: "asc" } });
    assert.equal(before.length, 2); assert.equal(before[0].dau, null); assert.equal(Number(before[0].iaaEarningKrw), 34);
    fixture.state.failIos = true;
    const failed = await withConsoleCollectionLock(async () => collectConsoleMetrics(new McpConsoleMetricsSource(reader!), now));
    assert.ok("results" in failed); assert.ok(failed.results.some((r) => r.missing.some((m) => m.metrics.includes("iaa.IOS"))));
    const after = await prisma.appConsoleMetricDaily.findMany({ where: { appId: app.id }, orderBy: { date: "asc" } });
    const numeric = (row: typeof before[number]) => Object.fromEntries(Object.entries(row).filter(([key]) => key !== "raw"));
    const existingAfter = after.filter((row) => row.date >= before[0].date);
    assert.deepEqual(existingAfter.map(numeric), before.map(numeric));
    assert.deepEqual((existingAfter[0].raw as Record<string, unknown>).iaaByOs, (before[0].raw as Record<string, unknown>).iaaByOs);
    const ledger = await prisma.metricCollectionLedger.findMany({ where: { appId: app.id, day: { gte: new Date("2026-10-10") } } });
    assert.equal(ledger.length, 2); assert.ok(ledger.every((cell) => cell.state === "observed"));
    // 새 날짜의 일부 지표만 있어도 저장하며, 빈 지표는 실제 NULL이다.
    const nextNow = new Date("2026-10-13T01:00:00Z");
    fixture.state.failIap = true;
    const partial = await withConsoleCollectionLock(async () => collectConsoleMetrics(new McpConsoleMetricsSource(reader!), nextNow));
    assert.equal(partial.state, "partial");
    const where = { appId_miniAppId_date: { appId: app.id, miniAppId: 61736, date: new Date("2026-10-12") } };
    const partialRow = await prisma.appConsoleMetricDaily.findUniqueOrThrow({ where });
    assert.equal(partialRow.avgSessionSec, 30); assert.equal(partialRow.iaaEarningKrw, 34); assert.equal(partialRow.iapTrxAmountKrw, null);
    assert.ok((partialRow.raw as Record<string, unknown>).iaaByOs);
    const partialLedger = await prisma.metricCollectionLedger.findFirstOrThrow({ where: { source: "ait_console", appId: app.id, listingId: 61736, day: new Date("2026-10-12") } });
    assert.equal(partialLedger.state, "failed"); assert.equal(partialLedger.sealed, false);
    const partialStatus = (await getConsoleSyncStatus()).apps.find((row) => row.slug === app.slug)!;
    assert.ok(partialStatus.firstIncompleteDate && partialStatus.firstIncompleteDate <= "2026-10-12");
    // 나중에 확인된 OS를 더해 광고를 복원하고 결제 미확인은 계속 NULL로 둔다.
    fixture.state.failIos = false;
    await withConsoleCollectionLock(async () => collectConsoleMetrics(new McpConsoleMetricsSource(reader!), nextNow));
    const adRow = await prisma.appConsoleMetricDaily.findUniqueOrThrow({ where });
    assert.equal(adRow.iaaEarningKrw, 34); assert.equal(adRow.iapTrxAmountKrw, null);
    fixture.state.failIap = false;
    const complete = await withConsoleCollectionLock(async () => collectConsoleMetrics(new McpConsoleMetricsSource(reader!), nextNow));
    assert.equal(complete.state, "complete");
    const fullRow = await prisma.appConsoleMetricDaily.findUniqueOrThrow({ where });
    assert.equal(fullRow.iapTrxAmountKrw, 0); assert.equal(fullRow.iaaEarningKrw, 34);
    assert.deepEqual((fullRow.raw as Record<string, unknown>).missingMetrics, []);
    assert.equal((await getConsoleSyncStatus()).apps.find((row) => row.slug === app.slug)?.firstIncompleteDate, null);
    // 직접 push도 내부 결측 목록을 몰라도 명시한 완전 지표로 복구할 수 있다.
    await prisma.appConsoleMetricDaily.update({ where, data: { raw: { missingMetrics: ["iap"] } } });
    await ingestConsoleMetrics({ apps: [{ slug: app.slug, miniAppId: 61736, workspaceId: 38345, days: [{ date: "2026-10-12", iaaImpressions: 6, iaaEarningKrw: 34, iapTrxAmountKrw: 0, iapSettlementKrw: 0, payingUsers: 0 }] }] }, nextNow);
    const pushed = await prisma.appConsoleMetricDaily.findUniqueOrThrow({ where });
    assert.deepEqual((pushed.raw as Record<string, unknown>).missingMetrics, []);
    // 합계 필드 없이 OS 원본만 복구한 직접 push도 결측 표시와 완료 상태를 함께 복구한다.
    const recoveredDate = "2026-10-17";
    await ingestConsoleMetrics({ apps: [{ slug: app.slug, miniAppId: 61736, days: [{ date: recoveredDate,
      iapTrxAmountKrw: 0, iapSettlementKrw: 0, payingUsers: 0,
      raw: { iaaByOs: { ANDROID: { date: recoveredDate, impression: 6, estimatedEarning: 34 } }, missingMetrics: ["iaa.IOS"] },
    }] }] }, nextNow);
    const recovered = await ingestConsoleMetrics({ apps: [{ slug: app.slug, miniAppId: 61736, days: [{ date: recoveredDate,
      raw: { iaaByOs: { IOS: { date: recoveredDate, impression: 2, estimatedEarning: 12 } } },
    }] }] }, nextNow);
    assert.equal(recovered.warnings.length, 0);
    const recoveredRow = await prisma.appConsoleMetricDaily.findFirstOrThrow({ where: { appId: app.id, miniAppId: 61736, date: new Date(recoveredDate) } });
    assert.equal(recoveredRow.iaaEarningKrw, 46);
    assert.deepEqual((recoveredRow.raw as Record<string, unknown>).missingMetrics, []);
    assert.equal((await prisma.metricCollectionLedger.findFirstOrThrow({ where: { source: "ait_console", appId: app.id, listingId: 61736, day: new Date(recoveredDate) } })).state, "observed");
    // 행이 없다는 백필 추정으로 실제 수집 실패 기록을 덮거나 재조회 대상에서 빼지 않는다.
    const absent = { source: "ait_console" as const, appId: app.id, listingId: 61736, day: "2026-10-07" };
    await recordObservations([{ ...absent, state: "failed", detail: "CONSOLE_STORAGE_FAILED" }], nextNow);
    await recordObservations([{ ...absent, state: "not_landed" }], nextNow);
    const preserved = await prisma.metricCollectionLedger.findFirstOrThrow({ where: { ...absent, day: new Date(absent.day) } });
    assert.equal(preserved.state, "failed"); assert.equal(preserved.detail, "CONSOLE_STORAGE_FAILED");
    assert.equal((await getConsoleSyncStatus()).apps.find((row) => row.slug === app.slug)?.firstIncompleteDate, absent.day);
    // 신규 unique 키를 동시에 만드는 서로 다른 OS 패치도 모두 보존한다.
    for (let i = 0; i < 4; i++) {
      const day = `2026-10-${13 + i}`;
      const patch = (os: string, impression: number, estimatedEarning: number) => ({ apps: [{ slug: app.slug, miniAppId: 61736, workspaceId: 38345,
        days: [{ date: day, raw: { iaaByOs: { [os]: { date: day, impression, estimatedEarning } } } }] }] });
      const results = await Promise.all([ingestConsoleMetrics(patch("ANDROID", 6, 34), nextNow), ingestConsoleMetrics(patch("IOS", 2, 12), nextNow)]);
      assert.ok(results.every((result) => result.upserts === 1 && result.errors.length === 0));
      const merged = await prisma.appConsoleMetricDaily.findUniqueOrThrow({ where: { appId_miniAppId_date: { appId: app.id, miniAppId: 61736, date: new Date(day) } } });
      assert.equal(merged.iaaImpressions, 8); assert.equal(merged.iaaEarningKrw, 46);
      assert.deepEqual(Object.keys((merged.raw as { iaaByOs: object }).iaaByOs).sort(), ["ANDROID", "IOS"]);
    }
    // 활동이 없는 날은 실패가 아니다. 확정된 날짜는 활동 0, 전날은 집계 대기로 남기고 값이 있는 칸은 덮지 않는다.
    fixture.state.idle = true;
    const idle = await withConsoleCollectionLock(async () => collectConsoleMetrics(new McpConsoleMetricsSource(reader!), new Date("2026-10-20T01:00:00Z")));
    fixture.state.idle = false;
    assert.ok("results" in idle); assert.ok(idle.results.every((r) => r.missing.length === 0 && r.errors.length === 0));
    const cell = async (day: string) => (await prisma.metricCollectionLedger.findFirstOrThrow({ where: { source: "ait_console", appId: app.id, listingId: 61736, day: new Date(day) } })).state;
    assert.equal(await cell("2026-10-07"), "empty"); // 값 없이 실패로 남았던 칸
    assert.equal(await cell("2026-10-13"), "failed"); // 값이 저장된 칸은 그대로
    assert.equal(await cell("2026-10-17"), "observed");
    assert.equal(await cell("2026-10-18"), "empty");
    assert.equal(await cell("2026-10-19"), "not_landed");
    // 실행 종료 뒤 잠금이 풀리고 새 프로세스에 해당하는 OAuth 인스턴스로 조회된다.
    await reader!.close(); reader = await createConsoleReader(await createFixtureOAuth(credential, fixture.fetcher));
    await new McpConsoleMetricsSource(reader).verifyWorkspace(); assert.equal(fixture.state.refreshes, 2);
    fixture.state.failIos = false; fixture.state.rateLimits = 10; fixture.state.retryAfter = "60";
    const limited = await withConsoleCollectionLock(async () => collectConsoleMetrics(new McpConsoleMetricsSource(reader!), nextNow));
    assert.equal(limited.state, "partial"); assert.ok("blocked" in limited && limited.blocked.some((b) => b.reason.includes("공급자 요청 제한")));
    assert.ok(fixture.state.rateLimits >= 8); // 진행 중인 최대 두 요청 외의 새 조회는 보내지 않는다.
    fixture.state.revoked = true;
    await assert.rejects((await createFixtureOAuth(credential, fixture.fetcher)).refresh(), /REAUTHENTICATION_REQUIRED/);
    assert.ok(!JSON.stringify({ result, failed, after }).includes("fixture-access"));
    await assert.rejects(withConsoleCollectionLock(async () => { throw new Error("fixture-failure"); }), /fixture-failure/);
    const unlocked = await other.$queryRaw<Array<{ acquired: number | bigint }>>`SELECT GET_LOCK('backoffice:ait-console-collect', 0) AS acquired`;
    assert.equal(Number(unlocked[0].acquired), 1); await other.$queryRaw`SELECT RELEASE_LOCK('backoffice:ait-console-collect')`;
    process.stdout.write(`HTTP MCP → 저장 서비스 → 격리 MySQL → 전체 ${AIT_LISTINGS.length}개 리스팅 readback 통과; 결측 보존·활동 0·집계 대기·동시 잠금·재시작·재인증 차단·실패 후 잠금 해제 통과\n`);
  } finally {
    await reader?.close(); await fixture.close(); await other.$disconnect();
    const appId = { in: apps.map((app) => app.id) };
    await prisma.appConsoleMetricDaily.deleteMany({ where: { appId } });
    await prisma.metricCollectionLedger.deleteMany({ where: { appId } }); await prisma.app.deleteMany({ where: { id: appId } });
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
