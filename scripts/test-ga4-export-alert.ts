import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { prisma } from "@/lib/prisma";
import { recordProviderObservation } from "@/lib/control-plane/service";

// 실제 수집·원장·장애 저장을 격리 MySQL에서 실행한다. BigQuery와 GA4 Data API만 대신한다.
const JOB = "backoffice-analytics-collect";
const now = new Date("2026-12-16T01:00:00Z"); // 기준일 2026-12-15, 창 12-06~12-15
const days = Array.from({ length: 10 }, (_, index) => `2026-12-${String(6 + index).padStart(2, "0")}`);
const linkName = "properties/123456/bigQueryLinks/test-link";
type Fixture = {
  landed: string[] | "missing-dataset" | "denied";
  events: Record<string, number> | "unavailable";
  linkedDay?: string | null;
  streamEvents?: { day: string; streamId: string; count: number }[];
  linkName?: string;
};

async function main() {
  const url = new URL(process.env.DATABASE_URL ?? "");
  assert.ok(["127.0.0.1", "localhost"].includes(url.hostname) && /qa|test/i.test(url.pathname), "localhost의 격리 QA DB가 필요합니다.");
  const directory = await mkdtemp(join(tmpdir(), "ga4-export-alert-"));
  const suffix = Date.now();
  const app = await prisma.app.create({ data: { slug: `qa-export-${suffix}`, repoId: BigInt(suffix), displayName: "내보내기 검수", repoFullName: `qa/export-${suffix}`, type: "APP", engine: "RN", marketTargets: ["web"], firebaseProject: "qa-fixture", ga4Dataset: "analytics_123456" } });
  try {
    const file = join(directory, "collect.cjs");
    await build({ bundle: true, platform: "node", format: "cjs", outfile: file, external: ["@prisma/client"], alias: { "@": resolve("src") },
      stdin: { resolveDir: process.cwd(), loader: "ts", contents: `import { collectMetrics } from "@/lib/core/analytics-collect"; import { prisma } from "@/lib/prisma";
        collectMetrics(new Date(process.env.QA_NOW), { appId: process.env.QA_APP_ID, windowDays: 10, runId: process.env.QA_RUN_ID })
          .then((result) => console.log(JSON.stringify(result)), (error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());` },
      plugins: [{ name: "provider-boundary", setup(builder) {
        builder.onResolve({ filter: /\/ga4\/(bigquery|event-counts|admin)$/ }, ({ path }) => ({ path, namespace: "qa" }));
        builder.onLoad({ filter: /bigquery$/, namespace: "qa" }, () => ({ loader: "js", contents: `const fixture = JSON.parse(process.env.QA_FIXTURE);
          export async function queryLandedEventTables() {
            if (fixture.landed === "missing-dataset") throw new Error("Not found: Dataset qa-fixture:analytics_123456");
            if (fixture.landed === "denied") throw new Error("403 Access Denied: Dataset qa-fixture:analytics_123456");
            return new Set(fixture.landed.map((day) => day.replaceAll("-", "")));
          }
          export async function queryDailyActivity() { return []; } export async function queryCohortRetention() { return []; } export async function queryDailyBreakdowns() { return []; }` }));
        builder.onLoad({ filter: /event-counts$/, namespace: "qa" }, () => ({ loader: "js", contents: `const fixture = JSON.parse(process.env.QA_FIXTURE);
          export async function queryStreamEventCounts() {
            console.error("QA_EVENT_COUNTS_CALLED");
            if (fixture.events === "unavailable") throw new Error("fixture unavailable");
            return fixture.streamEvents ?? Object.entries(fixture.events).map(([day, count]) => ({ day, count, streamId: "1001" }));
          }` }));
        builder.onLoad({ filter: /admin$/, namespace: "qa" }, () => ({ loader: "js", contents: `const fixture = JSON.parse(process.env.QA_FIXTURE);
          export async function queryDailyExportLink() {
            const linkedDay = fixture.linkedDay === undefined ? "2026-11-01" : fixture.linkedDay;
            return linkedDay && { name: fixture.linkName ?? ${JSON.stringify(linkName)}, linkedDay, streamIds: ["1001", "16537883351"] };
          }` }));
      } }] });

    let sequence = 0;
    const collect = async (fixture: Fixture, runAt = now) => {
      const runId = `qa-${suffix}-${++sequence}`;
      const child = spawnSync(process.execPath, [file], { encoding: "utf8", env: { ...process.env, NODE_PATH: resolve("node_modules"), QA_APP_ID: app.id, QA_NOW: runAt.toISOString(), QA_RUN_ID: runId, QA_FIXTURE: JSON.stringify(fixture), FEATURE_GA4_ANALYTICS: "true", GA4_SA_KEY_JSON: "fixture-provider-boundary" } });
      assert.equal(child.status, 0, child.stderr);
      const incident = await prisma.operationalIncident.findFirst({ where: { source: "collection", kind: JOB }, orderBy: { firstDetectedAt: "desc" } });
      const states = (await prisma.metricCollectionLedger.findMany({ where: { appId: app.id, source: "ga4" }, orderBy: { day: "asc" } })).map((row) => row.state);
      return { result: JSON.parse(child.stdout.trim()) as { errors: unknown[]; notLanded: number; missingExports: { detail: string }[] }, states, asked: child.stderr.includes("QA_EVENT_COUNTS_CALLED"), status: incident?.status ?? null, evidence: JSON.stringify(incident?.evidence ?? null) };
    };
    const without = (...missing: string[]) => days.filter((day) => !missing.includes(day));

    const pending = await collect({ landed: "missing-dataset", events: {} });
    assert.equal(pending.status, null, "이벤트가 없어 데이터셋이 생기지 않은 앱은 장애가 아닙니다.");
    assert.deepEqual(pending.result.errors, []); assert.equal(pending.result.notLanded, 10);
    assert.deepEqual([...new Set(pending.states)], ["not_landed"]);

    const justLinked = await collect({ landed: "missing-dataset", events: { "2026-12-08": 5, "2026-12-11": 9 }, linkedDay: "2026-12-11" });
    assert.equal(justLinked.status, null, "내보내기를 켜기 전의 이벤트는 누락이 아닙니다."); assert.deepEqual(justLinked.result.errors, []);

    const overdue = await collect({ landed: "missing-dataset", events: { "2026-12-08": 5 } });
    assert.equal(overdue.status, "OPEN"); assert.equal(overdue.result.errors.length, 1); assert.match(overdue.evidence, /수집 실패/u);
    const unverified = await collect({ landed: "missing-dataset", events: "unavailable" });
    assert.equal(unverified.status, "OPEN"); assert.equal(unverified.result.errors.length, 1);

    const fresh = await collect({ landed: without("2026-12-15", "2026-12-14", "2026-12-13"), events: "unavailable" });
    assert.equal(fresh.asked, false, "정상 지연 구간만 비었으면 GA4를 조회하지 않습니다.");
    assert.equal(fresh.status, "RECOVERED"); assert.equal(fresh.result.notLanded, 3);

    const missing = await collect({ landed: without("2026-12-10"), events: { "2026-12-10": 47 } });
    assert.equal(missing.status, "OPEN"); assert.match(missing.evidence, /12-10/u);
    assert.deepEqual(missing.result.errors, []);

    const quiet = await collect({ landed: without("2026-12-10"), events: {} });
    assert.equal(quiet.status, "RECOVERED", "이벤트가 없던 날은 장애로 남기지 않습니다.");
    assert.equal(quiet.states[days.indexOf("2026-12-10")], "not_landed", "원장은 활동 0으로 바꾸지 않습니다.");

    const beforeLink = await collect({ landed: without("2026-12-07", "2026-12-10"), events: { "2026-12-07": 3, "2026-12-10": 4 }, linkedDay: "2026-12-07" });
    assert.equal(beforeLink.status, "OPEN"); assert.deepEqual(beforeLink.result.missingExports.map((row) => row.detail), ["12-10"]);
    const unlinked = await collect({ landed: without("2026-12-07", "2026-12-10"), events: { "2026-12-07": 3, "2026-12-10": 4 }, linkedDay: null });
    assert.deepEqual(unlinked.result.missingExports.map((row) => row.detail), ["12-07, 12-10"], "연결이 사라지면 이벤트가 있는 날을 모두 알립니다.");

    const unknown = await collect({ landed: without("2026-12-10"), events: "unavailable" });
    assert.equal(unknown.status, "OPEN"); assert.match(unknown.evidence, /이벤트 유무 확인 실패/u);

    const before = unknown.states;
    const fixtures: Fixture[] = [{ landed: "missing-dataset", events: {} }, { landed: "denied", events: {} }];
    for (const fixture of fixtures) {
      const failed = await collect(fixture);
      assert.equal(failed.status, "OPEN", JSON.stringify(fixture)); assert.equal(failed.result.errors.length, 1);
      assert.match(failed.evidence, /수집 실패/u);
      assert.deepEqual(failed.states.filter((state) => state === "empty"), before.filter((state) => state === "empty"), "실패가 이미 확인한 날을 덮지 않습니다.");
    }
    const bakehandNow = new Date("2026-12-21T01:00:00Z");
    const bakehandLanded = ["11", "12", "15", "17", "18", "19", "20"].map((day) => `2026-12-${day}`);
    const bakehandFixture = {
      landed: bakehandLanded,
      events: {},
      streamEvents: [
        { day: "2026-12-13", streamId: "16537883351", count: 40 },
        { day: "2026-12-14", streamId: "16537883351", count: 6 },
        { day: "2026-12-16", streamId: "16537883351", count: 1 },
      ],
    };
    const withoutHistory = await collect(bakehandFixture, bakehandNow);
    assert.equal(withoutHistory.status, "OPEN");
    assert.deepEqual(withoutHistory.result.missingExports.map((row) => row.detail), ["12-13, 12-14, 12-16"]);

    await recordProviderObservation({
      repoId: app.repoId!,
      provider: "google-analytics",
      resourceType: "ga4-bigquery-link",
      resourceId: linkName,
      observedAt: new Date(),
      observedBy: "qa-fixture",
      idempotencyKey: `ga4-link-history-${suffix}`,
      payload: {
        schemaVersion: 1,
        streams: [{ streamId: "16537883351", firstLinkedAt: "2026-12-16T03:12:28.615Z", changeEventId: "qa-change-1" }],
      },
    });
    const beforeStreamLink = await collect(bakehandFixture, bakehandNow);
    assert.deepEqual(beforeStreamLink.result.missingExports, [], "AC1: 기존 속성에 나중에 추가된 스트림의 연결 전·당일을 제외합니다.");
    assert.equal(beforeStreamLink.status, "RECOVERED", "AC4: 동일한 누락 경고를 반복하지 않습니다.");
    assert.equal(beforeStreamLink.result.notLanded, 3);
    const reopened = await collect({
      ...bakehandFixture,
      landed: bakehandLanded.filter((day) => day !== "2026-12-17"),
      streamEvents: [
        ...bakehandFixture.streamEvents,
        { day: "2026-12-14", streamId: "1001", count: 1 },
        { day: "2026-12-17", streamId: "16537883351", count: 4 },
      ],
    }, bakehandNow);
    assert.deepEqual(reopened.result.missingExports.map((row) => row.detail), ["12-14, 12-17"], "AC2: 이미 연결된 스트림과 연결 뒤의 누락을 알립니다.");
    assert.equal(reopened.status, "OPEN");
    const differentLink = await collect({ ...bakehandFixture, linkName: "properties/123456/bigQueryLinks/other-link" }, bakehandNow);
    assert.deepEqual(differentLink.result.missingExports.map((row) => row.detail), ["12-13, 12-14, 12-16"], "AC3: 다른 연결의 날짜로 경고를 제외하지 않습니다.");
    console.log(JSON.stringify({ ok: true, cases: sequence, fixtureOnly: true }));
  } finally {
    await rm(directory, { recursive: true, force: true });
    await prisma.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
