import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { transpileModule, ScriptTarget } from "typescript";
import { parse, parseAllDocuments } from "yaml";

const source = readFileSync("src/lib/report/daily-publication.ts", "utf8");
function harness(changed: boolean, raced = false) {
  const start = source.indexOf("export async function correctDailyReport(");
  const compiled = transpileModule(source.slice(start).split("\nasync function enqueueFinancialEdition")[0].replace("export async", "async"), { compilerOptions: { target: ScriptTarget.ES2022 } }).outputText;
  const before = { published: { corrections: 0,dedupeKey:"metrics:highlight:2026-10-21:metric-insights" }, edition: { frozenAt: "2026-10-21" }, value: 1 };
  let images = 0, transactions = 0, analyses = 0, saves = 0, reads = 0;
  const db = { orgReportDaily: { findUnique: async () => { const newer = reads++ > 0 && raced; return { report: newer ? {...before, edition:{frozenAt:"2026-10-23"},value:3} : before, version: newer ? 5 : 3 }; } }, $queryRaw: async () => [] };
  const ports = {
    prisma: { ...db, $transaction: async (fn: (value: typeof db) => unknown) => { transactions++; return fn(db); } },
    parseOrgReportDocument: (x: unknown) => x, toDbDay: (x: string) => x,
    freezeDailyReport: async () => ({ doc: { ...before, edition: { frozenAt: "2026-10-22" }, value: changed ? 2 : 1 }, data: { frozenValue: changed ? 2 : 1 } }),
    Prisma: { TransactionIsolationLevel: { RepeatableRead: "RepeatableRead" } },
    sameReportFacts: (a: { value: number }, b: { value: number }) => a.value === b.value,
    metricNarrative: async (input: {frozenValue: number}) => { analyses++; assert.equal(input.frozenValue,2); return {text:"새 사실의 해설",fallback:false,provider:"fixture",model:"fixture",promptVersion:1}; },
    dailyReportImage: async () => { images++; return null; },
    reportCorrectionDiff: () => [], saveOrgReport: async (doc: {narrative:string;value:number}) => { saves++; assert.equal(doc.narrative,"새 사실의 해설");assert.equal(doc.value,2); return { version:4 }; },
    enqueueFinancialEdition: async()=>{}, orgReportUrl: () => null, enqueueNotification: async () => "event", requeueNotification: async () => 1,
    renderDailyEdition: () => "fixture report", notificationDestinations: () => [], SEORI_SENDER: {},
  };
  const correct = new Function(...Object.keys(ports), `${compiled}; return correctDailyReport;`)(...Object.values(ports));
  return { correct, images: () => images, transactions: () => transactions, analyses: () => analyses, saves: () => saves };
}

test("사실이 같은 보고서는 PNG 생성과 쓰기 트랜잭션을 생략한다", async () => {
  const h = harness(false);
  assert.deepEqual(await h.correct(new Date(), "2026-10-21"), { day: "2026-10-21", action: "none", version: 3, requeued: 0 });
  assert.equal(h.analyses(), 0); assert.equal(h.images(), 0); assert.equal(h.transactions(), 1);
});

test("최근 정정은 본문 8개를 동시에 조회하지 않는다", () => {
  const section = source.slice(source.indexOf("export async function correctRecentDailyReports"), source.indexOf("export async function correctDailyReport"));
  assert.match(section, /select: \{ date: true \}/);
  assert.doesNotMatch(section, /report: true/);
});

test("달라진 사실만 이미지를 만들고 새 버전과 같은 메시지 정정을 기록한다", async () => {
  const h = harness(true);
  assert.deepEqual(await h.correct(new Date(), "2026-10-21"), { day: "2026-10-21", action: "corrected", version: 4, requeued: 1 });
  assert.equal(h.analyses(), 1); assert.equal(h.images(), 1); assert.equal(h.transactions(), 2);
});

test("해설 생성 중 최신 정정이 먼저 발행되면 오래된 해설을 붙이지 않는다", async () => {
  const h = harness(true, true);
  assert.deepEqual(await h.correct(new Date(), "2026-10-21"), {day:"2026-10-21",action:"none",version:5,requeued:0});
  assert.equal(h.analyses(),1); assert.equal(h.saves(),0);
});

test("8일 정정은 웹이 아니라 전용 작업 하나에서만 실행한다", () => {
  const route = readFileSync("src/app/api/admin/metric-highlights/reconcile/route.ts", "utf8");
  assert.doesNotMatch(route, /correctRecentDailyReports/u);
  assert.match(route, /if \(day === null\)/u, "날짜 없는 호출은 거부합니다.");
  assert.match(readFileSync("scripts/report-correction-worker.ts", "utf8"), /correctRecentDailyReports\(\)/u);
  assert.doesNotMatch(readFileSync("k8s/proactive-cronjobs.yaml", "utf8"), /metric-highlights\/reconcile|backoffice-metric-daily-reconcile/u);
  const cron = parse(readFileSync("k8s/report-correction-cronjob.yaml", "utf8"));
  assert.equal(cron.metadata.name, "backoffice-metric-daily-reconcile");
  assert.equal(cron.spec.concurrencyPolicy, "Forbid");
  const container = cron.spec.jobTemplate.spec.template.spec.containers[0];
  assert.deepEqual(container.command, ["node", "/app/scripts-dist/report-correction-worker.cjs"]);
  assert.match(JSON.parse(readFileSync("package.json", "utf8")).scripts["build:scripts"], /scripts\/report-correction-worker\.ts/u);
  // 해설 생성 설정이 웹과 다르면 같은 보고서의 문장이 발행본과 정정본에서 달라진다.
  const web = parseAllDocuments(readFileSync("k8s/deployment.yaml", "utf8")).map((document) => document.toJS()).find((document) => document?.kind === "Deployment");
  const value = (env: Array<{ name: string; value?: string }>, name: string) => env.find((one) => one.name === name)?.value;
  for (const name of ["AUTH_URL", "CHAT_LLM_PROVIDER", "FEATURE_CLAUDE_ENABLED", "CLAUDE_CHAT_MODEL", "CLAUDE_CHAT_TIMEOUT_MS"]) {
    assert.equal(value(container.env, name), value(web.spec.template.spec.containers[0].env, name), name);
    assert.ok(value(container.env, name), name);
  }
});
