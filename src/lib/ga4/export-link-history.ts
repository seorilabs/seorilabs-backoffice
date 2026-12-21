import { z } from "zod";
import { metricDayOf } from "@/lib/analytics/metric-day";
import type { DailyExportLink } from "@/lib/ga4/admin";
import { prisma } from "@/lib/prisma";

const historySchema = z.object({
  schemaVersion: z.literal(1),
  streams: z.array(z.object({
    streamId: z.string().regex(/^\d+$/u),
    firstLinkedAt: z.string().datetime({ offset: true }),
    changeEventId: z.string().min(1),
  })),
});

/** 운영자가 확인한 공급자 이력만 사용한다. 다른 연결이나 스트림의 자료로 경고를 제외하지 않는다. */
export async function readStreamExportLinkedDays(
  appId: string,
  link: DailyExportLink,
  reportedStreamIds: readonly string[],
): Promise<Map<string, string>> {
  const activeStreamIds = new Set(link.streamIds.filter((streamId) => reportedStreamIds.includes(streamId)));
  const linkedDays = new Map<string, string>();
  if (!activeStreamIds.size) return linkedDays;

  const observations = await prisma.providerObservation.findMany({
    where: { appId, provider: "google-analytics", resourceType: "ga4-bigquery-link", resourceId: link.name },
    select: { payload: true, observedAt: true },
  });
  for (const observation of observations) {
    const parsed = historySchema.safeParse(observation.payload);
    if (!parsed.success) continue;
    for (const { streamId, firstLinkedAt } of parsed.data.streams) {
      const firstLinked = new Date(firstLinkedAt);
      if (!activeStreamIds.has(streamId) || firstLinked > observation.observedAt) continue;
      const day = metricDayOf(firstLinked);
      if (day < link.linkedDay) continue;
      const previous = linkedDays.get(streamId);
      if (previous === undefined || day < previous) linkedDays.set(streamId, day);
    }
  }
  return linkedDays;
}
