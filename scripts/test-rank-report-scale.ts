// 90일치 순위 이력이 있는 격리 DB에서 순위보고의 메모리 상한과 비교·그래프 값을 확인한다.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { prisma } from "@/lib/prisma";
import { keywordCycle } from "@/lib/market/keyword-cycle";
import { sendCycleKeywordRanks } from "@/lib/market/cycle-report";
import { metricDayOf } from "@/lib/analytics/metric-day";
import type { RankReport } from "@/lib/market/rank-report";

const DAYS = 90, APPS = 14, TERMS = 29, HOUR = 3_600_000, DAY = 24 * HOUR;
// 운영 Job 한도는 384Mi다. 기기와 할당기 차이를 감안해 여유를 둔다.
const MAX_RSS_MIB = 320;
const NOW = new Date("2201-03-31T12:40:00Z");
const url = new URL(process.env.DATABASE_URL ?? "");
if (url.hostname !== "127.0.0.1" || !url.pathname.endsWith("_contract_test")) throw Error("ISOLATED_DATABASE_REQUIRED");
process.env.SLACK_CHANNEL_METRICS_DAILY_ID = "C000RANK";

// 순위는 앱·검색어·시각만으로 정해지므로 기대값을 DB 조회 없이 계산할 수 있다.
const rankOf = (app: number, term: number, step: number) => {
  const value = createHash("sha256").update(`${app}:${term}:${step}`).digest().readUInt16BE() % 120;
  return value < 100 ? value + 1 : null;
};
const markets = [["app-store", "apple-search-api", "en_us"], ["google-play", "google-play-web", "en"]] as const;
const FAILED_TERM = 3, NEVER_TERM = 4;

async function seed() {
  assert.equal(await prisma.keywordObservation.count(), 0, "새 격리 DB를 사용합니다.");
  const apps: string[] = [];
  for (let i = 0; i < APPS; i++) apps.push((await prisma.app.create({ data: { slug: `rank-scale-${i}`, repoFullName: `qa/rank-scale-${i}`, displayName: `격리 앱 ${i}`, type: "GAME", engine: "GODOT", marketTargets: [] } })).id);
  const steps = DAYS * 3;
  for (let step = 0; step < steps; step++) {
    const start = new Date(keywordCycle(NOW).start.getTime() - Math.floor((steps - 1 - step) / 3) * DAY - [0, 7, 13][(steps - 1 - step) % 3] * HOUR);
    const batchId = keywordCycle(new Date(start.getTime() + HOUR)).id;
    const latest = step === steps - 1;
    await prisma.keywordCollectionBatch.create({ data: { id: batchId, sourceSha: "a".repeat(40), startedAt: start, completedAt: new Date(start.getTime() + HOUR / 2), plan: [] } });
    await prisma.keywordObservation.createMany({ data: apps.flatMap((appId, app) => markets.flatMap(([market, source, language]) => Array.from({ length: TERMS }, (_, term) => {
      // 직전 회차의 실패는 더 과거의 성공과 비교하고, 성공한 적 없는 검색어는 첫 관측이다.
      const failed = !latest && (term === NEVER_TERM || term === FAILED_TERM && step >= steps - 4);
      const rank = failed ? null : rankOf(app, term, step);
      return { id: createHash("sha256").update(`${batchId}:${appId}:${market}:${term}`).digest("hex"), batchId, appId, market, source, language, country: "kr", term: `검색어 ${term}`, revision: 1,
        sourceSha: "a".repeat(40), observedAt: new Date(start.getTime() + 60_000), status: failed ? "failed" : rank === null ? "absent" : "observed", rank, resultCount: failed ? null : 200,
        sourceUrl: `https://example.com/search?term=${"x".repeat(120)}`, errorCode: failed ? "SOURCE_REQUEST_FAILED" : null };
    }))) });
  }
  // 최근 7일의 보고서 전문도 운영과 같은 크기로 둔다.
  const rows = Array.from({ length: 822 }, (_, i) => ({ appId: `past-${i}`, term: `past-${i}`, note: "y".repeat(700) }));
  for (let i = 1; i <= 20; i++) await prisma.notificationEvent.create({ data: { dedupeKey: `keyword-report-cycle:past-${i}`, kind: "OPS_ALERT", occurredAt: new Date(NOW.getTime() - i * 8 * HOUR), payload: { rankReport: { version: 1, items: [], rows } } } });
  return apps;
}

async function verify() {
  const apps = await seed(), steps = DAYS * 3;
  const child = spawnSync(process.execPath, [...process.execArgv, process.argv[1], "send"], { env: process.env, encoding: "utf8", maxBuffer: 10_000_000 });
  assert.equal(child.status, 0, child.stderr);
  const measured = JSON.parse(child.stdout.trim().split("\n").at(-1)!) as { eventId: string; peakMiB: number; elapsedMs: number };
  const event = await prisma.notificationEvent.findUniqueOrThrow({ where: { id: measured.eventId }, include: { deliveries: true } });
  const report = (event.payload as unknown as { rankReport: RankReport }).rankReport;
  assert.equal(report.rows.length, APPS * TERMS * markets.length);
  for (const row of report.rows) {
    const app = apps.indexOf(row.appId), term = Number(row.term.split(" ")[1]);
    const previousStep = term === NEVER_TERM ? null : term === FAILED_TERM ? steps - 5 : steps - 2;
    assert.equal(row.rank, rankOf(app, term, steps - 1));
    assert.equal(row.previousRank, previousStep === null ? null : rankOf(app, term, previousStep), `${row.term} 이전 순위`);
    assert.equal(row.change === "첫 관측", previousStep === null);
  }
  assert.equal(report.items.length, 3);
  for (const item of report.items) {
    const app = apps.indexOf(item.appId), term = Number(item.term.split(" ")[1]);
    assert.equal(item.points.length, 28);
    item.points.forEach((point, index) => {
      // 하루 세 번 가운데 마지막 성공 관측을 그날의 값으로 쓴다.
      const step = steps - 1 - (27 - index) * 3;
      const expected = term === NEVER_TERM && index < 27 ? undefined : term === FAILED_TERM && index === 26 ? rankOf(app, term, steps - 5) : rankOf(app, term, step);
      assert.equal(point.state, expected === undefined ? "missing" : expected === null ? "outside" : "ranked", `${item.term} ${point.day}`);
      assert.equal(point.rank, expected ?? null);
    });
    assert.equal(item.points.at(-1)!.day, metricDayOf(NOW));
  }
  assert.equal(event.deliveries.length, 1);
  assert.ok(measured.peakMiB <= MAX_RSS_MIB, `최고 메모리 ${measured.peakMiB}MiB`);
  console.log(JSON.stringify({ status: "passed", observations: await prisma.keywordObservation.count(), ...measured }));
}

async function send() {
  const started = Date.now();
  const result = await sendCycleKeywordRanks(NOW);
  console.log(JSON.stringify({ eventId: result.eventId, peakMiB: Math.round(process.resourceUsage().maxRSS / 1024), elapsedMs: Date.now() - started }));
}
(process.argv[2] === "send" ? send() : verify()).catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
