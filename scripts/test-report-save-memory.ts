// 운영보다 큰 보고서를 격리 DB에 저장하고 읽으면서 메모리와 저장 내용을 확인한다.
import assert from "node:assert/strict";
import { prisma } from "@/lib/prisma";
import { saveOrgReport } from "@/lib/core/org-report";
import type { OrgReportDocument } from "@/lib/core/org-report-schema";
import { savePreparation } from "@/lib/report/daily-publication";
import { toDbDay } from "@/lib/analytics/metric-day";

const refDate = "2026-07-01", MiB = 1024 * 1024;
/** 한 번의 저장이 이보다 많이 쓰면 1GiB 정정 작업과 768MiB 웹이 함께 위험해진다. */
const LIMIT_MIB = 500;

function document(): OrgReportDocument {
  const at = "2026-07-02T02:00:00.000Z";
  const sources = Array.from({ length: 24_000 }, (_, index) => ({ appId: `qa-${index % 60}`, slug: `qa-${index % 60}`, appName: `검증 앱 ${index % 60}`, source: "apple-analytics", reportType: `Report-${index}`,
    account: "11111111-1111-1111-1111-111111111111", credentialId: "shared/apple/app-store-connect-uploader", state: "observed" as const, dataThrough: refDate, reason: "검증용 수집 설명입니다. ".repeat(6), remedy: "", runId: `run-${index}`, configRevision: 1 }));
  return {
    version: 1, refDate, generatedAt: at, origin: "published", narrative: null, costs: null,
    summary: { ga4: { apps: 1, dau: 10 }, console: { apps: 0, iaaKrw: null, iapTrxKrw: null, lagDays: null } }, apps: [], movements: [], referrers: [], consoleMeta: { refDate: null, lagDays: null, listings: 0, onRefDate: 0, missing: [] },
    edition: { cutoffAt: at, dueAt: at, frozenAt: at, inputHash: "qa", sources, trend: [], cohorts: [], providerMetrics: [], weekly: [], context: [], changes: [], conclusions: [], actions: [] },
  } as unknown as OrgReportDocument;
}

async function main() {
  const database = new URL(process.env.DATABASE_URL ?? "");
  assert.ok(["127.0.0.1", "localhost"].includes(database.hostname) && /qa|test/i.test(database.pathname), "localhost의 격리 QA DB가 필요합니다.");
  const date = toDbDay(refDate);
  assert.equal(await prisma.orgReportDaily.count({ where: { date } }), 0, "새 격리 DB를 사용하세요. 기존 자료를 지우지 않습니다.");
  const doc = document(), text = JSON.stringify(doc);
  assert.ok(Buffer.byteLength(text) >= 12 * MiB, `운영 보고서보다 큰 문서 (${(Buffer.byteLength(text) / MiB).toFixed(1)}MiB)`);
  const before = process.memoryUsage().rss;
  const peak = () => Math.round(process.resourceUsage().maxRSS / 1024 - before / MiB);

  assert.equal((await saveOrgReport(doc)).version, 1);
  doc.summary.ga4.dau = 11;
  assert.equal((await saveOrgReport(doc)).version, 2);
  await prisma.$transaction((db) => savePreparation(db, doc, new Date(doc.generatedAt)));
  const used = peak();

  const daily = await prisma.orgReportDaily.findUniqueOrThrow({ where: { date } });
  const revisions = await prisma.orgReportRevision.findMany({ where: { date }, orderBy: { version: "asc" } });
  const preparation = await prisma.orgReportPreparation.findUniqueOrThrow({ where: { date } });
  assert.deepEqual(daily.report, JSON.parse(JSON.stringify(doc)));
  assert.equal(daily.ga4Dau, 11);
  assert.deepEqual(revisions.map((row) => row.version), [1, 2]);
  assert.equal((revisions[0].report as unknown as OrgReportDocument).summary.ga4.dau, 10, "앞 버전은 덮어쓰지 않는다");
  assert.deepEqual(revisions[1].report, daily.report);
  assert.deepEqual(preparation.document, daily.report);
  console.log(JSON.stringify({ documentMiB: Number((Buffer.byteLength(text) / MiB).toFixed(1)), saves: 3, extraPeakMiB: used, limitMiB: LIMIT_MIB }));
  assert.ok(used <= LIMIT_MIB, `저장 중 메모리 ${used}MiB가 ${LIMIT_MIB}MiB를 넘습니다.`);
  await prisma.orgReportPreparation.deleteMany({ where: { date } });
  await prisma.orgReportRevision.deleteMany({ where: { date } });
  await prisma.orgReportDaily.deleteMany({ where: { date } });
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
