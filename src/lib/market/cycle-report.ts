import { recordCollectionIssue } from "@/lib/notifications/collection-issues";
import { Prisma, type KeywordObservation } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { metricDayOf, parseMetricDay } from "@/lib/analytics/metric-day";
import { notificationDestinations } from "@/lib/notifications/destinations";
import { enqueueNotification, requeueNotification, retryDeadLetterNotification } from "@/lib/notifications/outbox";
import { sourceStateLabel } from "@/lib/insights/collection-state";
import { keywordCycle, marketLabel } from "./keyword-cycle";
import { rankReportKey, rankReportText, sameRankReportContent, type RankReport, type RankReportItem } from "./rank-report";
import { keywordObservationId, keywordSuccess, type KeywordTask } from "./keyword-collector";
import { getLatestCategoryRankSummaries } from "./category-collector";
import type { KeywordRow } from "./keyword-monitoring";
export const rankRowIdentity = (r: Pick<KeywordRow, "appId" | "country" | "term" | "market" | "source" | "language">) => JSON.stringify([r.appId, r.market ?? "app-store", r.source ?? "apple-search-api", r.country, r.language ?? "en_us", r.term]);
/** 시각 내림차순인 성공 이력에서 첫 관측을 유지한다. 동률의 기존 우선순위도 보존한다. */
export function indexRankHistory<T extends Parameters<typeof rankRowIdentity>[0] & { observedAt: Date }>(history: readonly T[]) {
  const indexed = new Map<string, { latest: T; byDay: Map<string, T> }>();
  for (const point of history) {
    const identity = rankRowIdentity(point);
    let group = indexed.get(identity);
    if (!group) {
      group = { latest: point, byDay: new Map<string, T>() };
      indexed.set(identity, group);
    }
    const day = metricDayOf(point.observedAt);
    if (!group.byDay.has(day)) group.byDay.set(day, point);
  }
  return indexed;
}
const DAY_MS = 86_400_000;
const rankPointSelect = { appId: true, market: true, source: true, country: true, language: true, term: true, rank: true, resultCount: true, observedAt: true } as const;
const rankTarget = (row: KeywordObservation) => ({ appId: row.appId, market: row.market, source: row.source, country: row.country, language: row.language, term: row.term });
const successBetween = (from: Date, before: Date) => ({ status: { in: ["observed", "absent"] }, observedAt: { gte: from, lt: before } });
/**
 * 검색어별 직전 성공 관측. 이력 전체를 읽으면 보고 Job의 메모리 한도를 넘으므로,
 * 직전 회차에서 찾고 거기에 성공이 없는 검색어만 90일 안에서 더 거슬러 찾는다.
 */
async function previousObservations(current: KeywordObservation[], before: Date, now: Date) {
  const success = successBetween(new Date(now.getTime() - 90 * DAY_MS), before);
  const batch = await prisma.keywordCollectionBatch.findFirst({ where: { startedAt: { lt: before } }, orderBy: { startedAt: "desc" }, select: { id: true } });
  const indexed = indexRankHistory(batch ? await prisma.keywordObservation.findMany({ where: { batchId: batch.id, ...success }, select: rankPointSelect, orderBy: { observedAt: "desc" } }) : []);
  for (const row of current) {
    const identity = rankRowIdentity(row);
    if (indexed.has(identity)) continue;
    // DB 비교는 대소문자와 가나 종류를 구분하지 않는다. 몇 건을 읽어 같은 검색어만 쓴다.
    const older = await prisma.keywordObservation.findMany({ where: { ...rankTarget(row), ...success }, select: rankPointSelect, orderBy: { observedAt: "desc" }, take: 10 });
    const found = indexRankHistory(older).get(identity);
    if (found) indexed.set(identity, found);
  }
  return indexed;
}
export function selectCycleItems(candidates: RankReportItem[], previous: Pick<RankReport, "items">[], brand: (item: RankReportItem) => boolean) {
  const introduced = previous.flatMap(report => report.items);
  const eligible = candidates.filter(item => !introduced.some(before => rankRowIdentity(before) === rankRowIdentity(item) && before.rank === item.rank && (item.rank!==null || before.resultCount===item.resultCount)));
  const counts = (item: RankReportItem) => introduced.filter(before => rankRowIdentity(before) === rankRowIdentity(item)).length;
  const sorted = [...eligible].sort((a,b) => counts(a)-counts(b) || a.term.localeCompare(b.term) || a.appId.localeCompare(b.appId));
  const selected: RankReportItem[] = [];
  const canAdd = (item: RankReportItem) => selected.length < 3 && (!brand(item) || !selected.some(brand));
  const add = (pool: RankReportItem[], limit: number) => {
    let added = 0;
    for (const distinct of [true, false]) for (const item of pool) {
      if (added >= limit || selected.some(before=>rankRowIdentity(before) === rankRowIdentity(item)) || !canAdd(item)) continue;
      if (distinct && selected.some(before => before.appId === item.appId)) continue;
      // 다른 앱 후보가 있으면 같은 앱을 먼저 채우지 않는다.
      if (!distinct && eligible.some(other => !selected.some(before=>rankRowIdentity(before) === rankRowIdentity(other)) && canAdd(other) && !selected.some(before => before.appId === other.appId))) continue;
      selected.push(item); added++;
    }
  };
  add(sorted.filter(item => item.score > 0).sort((a,b)=>b.score-a.score || counts(a)-counts(b)), 2);
  add(sorted.map(item => item.score > 0 ? {...item, score:0, reason:item.change} : item), 3-selected.length);
  return selected;
}
export function rankChangeBoundary(previous: {rank:number|null;resultCount:number|null}|undefined, current: {rank:number|null;resultCount:number|null}) {
  if (!previous) return undefined;
  return [10,20,50,100].find(limit=>{
    if ((previous.rank === null && (previous.resultCount ?? 0)<limit) || (current.rank === null && (current.resultCount ?? 0)<limit)) return false;
    return (previous.rank !== null && previous.rank<=limit) !== (current.rank !== null && current.rank<=limit);
  });
}
export function rankCollectionReady(batch: {completedAt: Date | null; startedAt: Date}, now: Date, scheduledAt = batch.startedAt) {
  return batch.completedAt !== null || now.getTime() >= Math.min(batch.startedAt.getTime(), scheduledAt.getTime()) + 70 * 60_000;
}
export function rankCollectionCoverage(expected: number, stored: number, successful: number) {
  return `검색 위치 수집 ${stored}/${expected}개 · 비교 가능 ${successful}개 · 미수집 ${Math.max(0, expected-stored)}개 · 실패·보류 ${stored-successful}개`;
}
export async function sendCycleKeywordRanks(now = new Date(), requestedDay?: string): Promise<{batchId:string;status?:string;eventId?:string;items?:string[]}> {
  if (requestedDay !== undefined && (!parseMetricDay(requestedDay) || requestedDay > metricDayOf(now))) throw Error("INVALID_REPORT_DAY");
  const cycle = keywordCycle(now);
  if (requestedDay && requestedDay !== cycle.day) throw Error("REPORT_REQUIRES_CURRENT_CYCLE");
  const batch = await prisma.keywordCollectionBatch.findUnique({ where: { id: cycle.id } });
  if (batch && !rankCollectionReady(batch, now, cycle.start)) return { batchId: cycle.id, status: "collection_incomplete" };
  const current = await prisma.keywordObservation.findMany({ where: { batchId: cycle.id } });
  const tasks = (batch?.plan ?? []) as unknown as KeywordTask[];
  const missingIds = new Set<string>();
  for (const task of tasks) {
    const id = keywordObservationId(cycle.id, task);
    if (current.some(row => row.id === id)) continue;
    missingIds.add(id);
    current.push({ id, batchId:cycle.id, appId:task.appId, market:task.market, source:task.market === "app-store" ? "apple-search-api" : "google-play-web",
      country:task.country, language:task.language, term:task.term, revision:task.revision, sourceSha:batch!.sourceSha,
      observedAt:now, status:"not_collected", rank:null, resultCount:null, isBrand:false, sourceUrl:"",errorCode:"COLLECTION_INCOMPLETE" });
  }
  const before = batch?.startedAt ?? cycle.start;
  // 지난 회차 관측은 바뀌지 않는다. 발송 트랜잭션 밖에서 읽어 이력 행을 잠그지 않는다.
  const previousByIdentity = await previousObservations(current, before, now);
  return prisma.$transaction(async tx => {
    const dedupeKey = `keyword-report-cycle:${cycle.day}-${cycle.reportSlot}`;
    const existing = await tx.notificationEvent.findUnique({ where: { dedupeKey } });
    // 보고서 전문은 건당 수백 KB다. 반복 소개를 막는 데 쓰는 항목만 꺼낸다.
    const previousReports = await tx.$queryRaw<Pick<RankReport, "items">[]>`
      SELECT JSON_EXTRACT(payload, '$.rankReport.items') AS items FROM notification_event
      WHERE dedupeKey LIKE 'keyword-report-cycle:%' AND dedupeKey <> ${dedupeKey}
        AND occurredAt >= ${new Date(now.getTime() - 7 * DAY_MS)} AND occurredAt <= ${now}
        AND JSON_TYPE(JSON_EXTRACT(payload, '$.rankReport.items')) = 'ARRAY'`;
    const apps = await tx.app.findMany({ where: { id: { in: [...new Set(current.map(row=>row.appId))] } }, select: { id: true, displayName: true } });
    const dates = Array.from({length:28}, (_,i) => metricDayOf(new Date(now.getTime()-(27-i)*86400000)));
    const rows: KeywordRow[] = [], candidates: RankReportItem[] = [];
    for (const row of current) {
      const previous = previousByIdentity.get(rankRowIdentity(row))?.latest;
      const appName = apps.find(app=>app.id === row.appId)?.displayName ?? row.appId;
      const success=keywordSuccess(row.status),state=success?"수집됨":sourceStateLabel(row.status);
      const ranked = !success ? state : row.rank === null ? `반환된 ${row.resultCount}개 목록에 없음` : `${row.rank}위`;
      const change = !success ? "비교 불가" : !previous ? "첫 관측" : previous.rank === row.rank ? "변화 없음" : previous.rank === null ? "결과 목록 진입" : row.rank === null ? "결과 목록 이탈" : `${Math.abs(row.rank-previous.rank)}계단 ${row.rank < previous.rank ? "상승" : "하락"}`;
      const item: KeywordRow = { appId: row.appId, appName, country: row.country, term: row.term, revision: row.revision, state, rank: success?row.rank:null, rankLabel: ranked, previousRank: previous?.rank ?? null, previousDay: previous ? metricDayOf(previous.observedAt) : null, change, observedAt: success?row.observedAt:null, attemptedAt:missingIds.has(row.id)||row.errorCode === "CYCLE_BUDGET_EXCEEDED"?null:row.observedAt.toISOString(),attemptState:state, sourceUrl: row.sourceUrl, market: row.market, source: row.source, language: row.language, resultCount: row.resultCount, previousAt: previous?.observedAt.toISOString() ?? null, observationId: row.id, isBrand: row.isBrand };
      rows.push(item);
      if(!success)continue;
      const crossed = rankChangeBoundary(previous,row);
      const material = previous && previous.rank !== null && row.rank !== null && Math.min(previous.rank,row.rank) <= 50 && Math.abs(previous.rank-row.rank) >= 10;
      candidates.push({ ...item, observedAt: row.observedAt.toISOString(), points: [], reason: crossed ? `상위 ${crossed}개 ${row.rank !== null && row.rank <= crossed ? "진입" : "이탈"}` : material ? "상위권의 뚜렷한 순위 변화" : change, score: crossed ? 1000-crossed : material ? 100 : 0 });
    }
    const brand = (item: RankReportItem) => item.isBrand === true;
    const selected = selectCycleItems(candidates, previousReports, brand);
    const targets = current.filter(row => selected.some(item => rankRowIdentity(item) === rankRowIdentity(row)));
    const charted = indexRankHistory(targets.length ? await tx.keywordObservation.findMany({ where: { OR: targets.map(rankTarget), ...successBetween(new Date(now.getTime() - 28 * DAY_MS), before) }, select: rankPointSelect, orderBy: { observedAt: "desc" } }) : []);
    const items = selected.map((item): RankReportItem => ({ ...item, points: dates.map(day => { const found = day === cycle.day ? item : charted.get(rankRowIdentity(item))?.byDay.get(day); return { day, rank: found?.rank ?? null, state: !found ? "missing" : found.rank === null ? "outside" : "ranked" }; }) }));

    const report: RankReport = { version: 1, day: cycle.day, capturedAt: now.toISOString(), items, rows: rows.map(row=>({...row, observedAt: row.observedAt?.toISOString() ?? null})) };
    const categorySummaries = await getLatestCategoryRankSummaries(now);
    report.categories=categorySummaries;
    if(batch && !batch.completedAt){
      const marker=await tx.notificationEvent.findUnique({where:{dedupeKey:`keyword-collection-run:${cycle.id}`},select:{payload:true}});
      const runId=(marker?.payload as {runId?:string}|null)?.runId;
      const incomplete=rows.filter(r=>r.state!=="수집됨");
      // 구 이미지의 UID를 추정하지 않는다. 미실행·프로세스 실패는 배치 감시자가 보고한다.
      if(runId)await recordCollectionIssue({job:"backoffice-keyword-collection",runId,at:now,failed:incomplete.length>0,target:"스토어 검색 위치",items:incomplete.slice(0,12).map(r=>`${r.appName} ${r.market} ${r.country} ${r.term}: ${r.state}`),period:cycle.day,cause:"일부 검색 관측 실패 또는 미수집",action:"순위 수집 원장에서 실패한 대상의 응답·권한을 확인하세요."},tx);
    }
    const base = env.optional("AUTH_URL") || "https://backoffice.vzyx.xyz", url = `${base}/feedback/rank-reports/${rankReportKey(report)}`;
    const text = rankReportText(report,url);
    const previousReport=(existing?.payload as {rankReport?:RankReport}|undefined)?.rankReport;
    if(existing && previousReport && sameRankReportContent(previousReport,report) && (existing.payload as {text?:string}).text === text){
      await retryDeadLetterNotification(existing.id,tx);
      return {batchId:cycle.id,eventId:existing.id,status:"same_cycle"};
    }
    const payload = { text, editable: true, sender: "seori", refDate: cycle.day, report: { category: "change", reason: "SEARCH_VISIBILITY_OBSERVATION" }, rankReport: report, components: [{ type:1, components:[{type:2,style:5,label:"전체 보고서와 근거 열기",url}] }], embed: { title: "검색 위치 관측", color: 0x2563eb, footer: `${cycle.day} ${cycle.reportSlot.slice(0,2)}:${cycle.reportSlot.slice(2)} KST` } };
    await enqueueNotification({ dedupeKey:`keyword-report:${rankReportKey(report)}`,kind:"OPS_ALERT",payload: JSON.parse(JSON.stringify(payload)) as Prisma.InputJsonObject,occurredAt:now,destinations:[] },tx);
    const eventId = await enqueueNotification({ dedupeKey,kind:"OPS_ALERT",payload:JSON.parse(JSON.stringify(payload)) as Prisma.InputJsonObject,occurredAt:now,destinations:notificationDestinations(["metrics-daily"]) },tx);
    if(existing)await requeueNotification(eventId,tx);
    return { batchId:cycle.id,eventId,items:items.map(item=>`${marketLabel(item.market)}:${item.term}`) };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });
}
