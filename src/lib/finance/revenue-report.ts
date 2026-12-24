import { Prisma } from "@prisma/client";
import { metricDayOf, toDbDay } from "@/lib/analytics/metric-day";
import { notificationDestinations } from "@/lib/notifications/destinations";
import { enqueueNotification, requeueNotification, retryDeadLetterNotification } from "@/lib/notifications/outbox";
import { SEORI_SENDER } from "@/lib/notifications/sender";
import { prisma } from "@/lib/prisma";
import { retryPrismaConflict } from "@/lib/prisma-conflict";
import type { RevenueCell } from "./revenue";
import { renderRevenueReport } from "./revenue-presentation";
import { readRevenue } from "./revenue-sources";

const SOURCE = "revenue-report", TARGET = "daily";

/** 하루에 한 메시지만 둔다. 다시 실행하면 새로 보내지 않고 이미 보낸 메시지를 고친다. */
export async function enqueueDailyReport(input: { dedupeKey: string; text: string; reason: string; now: Date }, db: Prisma.TransactionClient) {
  const prior = await db.notificationEvent.findUnique({ where: { dedupeKey: input.dedupeKey }, select: { id: true, payload: true } });
  const eventId = await enqueueNotification({ dedupeKey: input.dedupeKey, kind: "OPERATIONAL_EVENT", occurredAt: input.now,
    payload: { text: input.text, editable: true, sender: SEORI_SENDER, report: { category: "change", reason: input.reason } },
    destinations: notificationDestinations(["app-ops"]) }, db);
  if (prior) await ((prior.payload as { text?: string } | null)?.text === input.text ? retryDeadLetterNotification(eventId, db) : requeueNotification(eventId, db));
  return eventId;
}

/** 이번에 확인한 판매를 메시지와 한 transaction으로 저장해 다음 보고의 비교 기준으로 쓴다. */
export async function sendRevenueReport(now = new Date()) {
  const day = metricDayOf(now), dedupeKey = `revenue-report:${day}`;
  return retryPrismaConflict(() => prisma.$transaction(async (db) => {
    const { cells, basis } = await readRevenue(day, now, db);
    // 같은 날 다시 실행해도 어제까지의 보고와 비교한다.
    const before = await db.sourceCollectionRun.findFirst({ where: { source: SOURCE, target: TARGET, dataThrough: { lt: toDbDay(day) } }, orderBy: [{ dataThrough: "desc" }, { startedAt: "desc" }], select: { coverage: true } });
    const previous = before ? (before.coverage as unknown as { cells: RevenueCell[] }).cells : null;
    await db.sourceCollectionRun.create({ data: { source: SOURCE, target: TARGET, status: "observed", startedAt: now, completedAt: new Date(), dataThrough: toDbDay(day), coverage: JSON.parse(JSON.stringify({ day, cells })) } });
    const eventId = await enqueueDailyReport({ dedupeKey, text: renderRevenueReport({ day, cells, previous, basis }), reason: "DAILY_REVENUE_REPORT", now }, db);
    return { day, dedupeKey, eventId, cells: cells.length };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 60_000 }));
}
