import { Prisma, type OperationalIncident } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { metricDayOf, metricDayStart } from "@/lib/analytics/metric-day";
import { kstDateTime } from "@/lib/format/kst";
import { EMBED_COLOR } from "@/lib/notifications/style";
import type { MessageRender } from "@/lib/notifications/format";
import {
  notificationDestinations,
  isDestinationKey,
} from "@/lib/notifications/destinations";
import { enqueueNotification } from "@/lib/notifications/outbox";
import type { MessageActionRow } from "@/lib/notifications/channel";

// 예약 작업의 실패는 같은 카드 수정만으로는 첫날 이후 알림이 울리지 않는다.
// 하루 한 번 도는 작업의 시각이 흔들려도 매일 알리도록 하루보다 조금 짧게 잡는다.
const REMINDED_SOURCES = new Set(["collection", "scheduled-batch"]);
const REMINDER_INTERVAL_MS = 20 * 3_600_000;

/** 실패가 며칠째 이어지는지 알리는 문구. 첫날과 복구 뒤에는 쓰지 않는다. */
function ongoingLabel(incident: OperationalIncident): string | null {
  if (!REMINDED_SOURCES.has(incident.source) || incident.status === "RECOVERED") return null;
  const start = (at: Date) => metricDayStart(metricDayOf(at)).getTime();
  const days = Math.round((start(incident.lastDetectedAt) - start(incident.firstDetectedAt)) / 86_400_000) + 1;
  return days > 1 ? `최초 ${kstDateTime(incident.firstDetectedAt)}부터 ${days}일째 계속됩니다.` : null;
}

export function incidentComponents(
  incident: Pick<
    OperationalIncident,
    "id" | "status" | "assignedUserId" | "source"
  >,
): MessageActionRow[] {
  if (incident.status === "RECOVERED" || incident.source === "collection") return [];
  return [
    {
      type: 1,
      components: [
        {
          type: 2,
          style: 2,
          label: incident.status === "OPEN" ? "확인" : "확인됨",
          custom_id: `incident:ack:${incident.id}`,
          disabled: incident.status !== "OPEN",
        },
        {
          type: 2,
          style: 1,
          label: incident.assignedUserId ? "담당 지정됨" : "내가 담당",
          custom_id: `incident:assign:${incident.id}`,
          disabled: Boolean(incident.assignedUserId),
        },
        {
          type: 2,
          style: 3,
          label: "해결 처리",
          custom_id: `incident:resolve:${incident.id}`,
        },
      ],
    },
  ];
}

/**
 * 장애 카드.
 *
 * 이 카드는 같은 메시지를 편집해 수명주기를 표현한다. 그래서 상태별 색을 따로 만들지
 * 않고 결과 색을 그대로 태운다 — 발생(빨강)에서 확인됨(주황)을 거쳐 복구(초록)로
 * 흘러가는 편이, 고정된 "장애색" 하나보다 지금 상태를 정확히 전달한다.
 */
export function incidentRender(incident: OperationalIncident): MessageRender {
  if (incident.source === "collection") {
    const e=incident.evidence as Prisma.JsonObject ?? {};
    const clean=(v: unknown)=>String(v ?? "미확인").replace(/[@<>]/g, "");
    const text=incident.status === "RECOVERED" ? `✅ ${clean(e.target ?? incident.summary)} 수집 문제가 해결됐습니다.` : [
      `⚠️ 대상: ${clean(e.target ?? incident.summary)}`,`실패 항목: ${clean(e.items)}`,`기준 기간: ${clean(e.period)}`,`원인: ${clean(e.cause)}`,`필요 조치: ${clean(e.action)}`,ongoingLabel(incident),`[상세 기록](${clean(e.url)})`,
    ].filter(Boolean).join("\n");
    return {text,embed:{title:incident.status === "RECOVERED" ? "수집 복구" : "수집 확인 필요",color:incident.status === "RECOVERED" ? EMBED_COLOR.SUCCESS : EMBED_COLOR.WARNING}};
  }
  const icon =
    incident.status === "RECOVERED"
      ? "✅"
      : incident.severity === "critical"
        ? "🚨"
        : "⚠️";
  const state =
    incident.status === "OPEN"
      ? "발생"
      : incident.status === "ACKNOWLEDGED"
        ? "확인됨"
        : incident.evidence &&
            typeof incident.evidence === "object" &&
            !Array.isArray(incident.evidence) &&
            incident.evidence.resolutionSource === "operator"
          ? "운영자 해결 처리"
          : "복구";
  const color =
    incident.status === "RECOVERED"
      ? EMBED_COLOR.SUCCESS
      : incident.status === "ACKNOWLEDGED" || incident.severity !== "critical"
        ? EMBED_COLOR.WARNING
        : EMBED_COLOR.FAILURE;
  const evidence =
    incident.evidence &&
    typeof incident.evidence === "object" &&
    !Array.isArray(incident.evidence)
      ? (incident.evidence as Prisma.JsonObject)
      : {};
  const lines = [
    `상태: **${state}** · 최초 ${kstDateTime(incident.firstDetectedAt)}`,
  ];
  const ongoing = ongoingLabel(incident);
  if (ongoing) lines.push(ongoing);
  if (incident.source === "metrics")
    lines.push("지표 이상입니다. 서비스 이용 불가가 확인된 것은 아닙니다.");
  if (evidence.impact) lines.push(`영향: ${String(evidence.impact)}`);
  if (evidence.action && incident.status !== "RECOVERED")
    lines.push(`조치: ${String(evidence.action)}`);
  const labels: Record<string, string> = {
    latestDau: "최근 활성 사용자",
    baselineMedianDau: "기준 활성 사용자",
    dropPct: "감소율",
    adCompletions: "광고 완료",
    networkAdImpressions: "광고 노출",
    platform: "마켓·광고 서비스",
    purchaseEnvironment: "주문 환경",
    outcome: "처리 결과",
    resolvedBy: "해결 처리자",
  };
  const facts = Object.entries(evidence)
    .filter(
      ([key, value]) =>
        !["impact", "action", "eventType", "resolutionSource"].includes(key) &&
        ["string", "number", "boolean"].includes(typeof value),
    )
    .slice(0, 6);
  if (facts.length)
    lines.push(
      "근거: " +
        facts
          .map(
            ([key, value]) =>
              `${labels[key] ?? key} ${key === "resolvedBy" ? `<@${String(value)}>` : String(value)}`,
          )
          .join(" · "),
    );
  if (incident.acknowledgedBy)
    lines.push(`확인: <@${incident.acknowledgedBy}>`);
  if (incident.assignedUserId)
    lines.push(`담당: <@${incident.assignedUserId}>`);
  if (incident.recoveredAt)
    lines.push(`복구 시각: ${kstDateTime(incident.recoveredAt)}`);
  return {
    text: lines.join("\n"),
    embed: {
      title: `${icon} ${incident.summary}`,
      color,
      // 최근 관측은 상자 하단에 맡긴다. 이 카드는 신호가 올 때마다 편집되므로
      // "마지막으로 언제 관측됐나" 가 늘 필요하다.
      timestamp: incident.lastDetectedAt.toISOString(),
    },
  };
}

export function incidentDeliveryMode(
  providerMessageId: string | null,
): { kind: "edit"; messageId: string } | { kind: "create" } {
  return providerMessageId
    ? { kind: "edit", messageId: providerMessageId }
    : { kind: "create" };
}

const reminderKey = (incidentId: string) => `incident-reminder:${incidentId}:`;

async function reminderDue(
  incident: OperationalIncident,
  detectedAt: Date,
  db: Pick<Prisma.TransactionClient, "notificationEvent">,
): Promise<boolean> {
  if (!REMINDED_SOURCES.has(incident.source)) return false;
  const last = await db.notificationEvent.findFirst({
    where: { dedupeKey: { startsWith: reminderKey(incident.id) } },
    orderBy: { occurredAt: "desc" },
    select: { occurredAt: true },
  });
  const alertedAt = last?.occurredAt ?? incident.firstDetectedAt;
  return detectedAt.getTime() - alertedAt.getTime() >= REMINDER_INTERVAL_MS;
}

async function enqueueIncident(
  incident: OperationalIncident,
  signalId: string,
  db: Pick<Prisma.TransactionClient, "notificationEvent"> = prisma,
  reminder = false,
): Promise<void> {
  await enqueueNotification(
    {
      dedupeKey: `${reminder ? reminderKey(incident.id) : `incident:${incident.id}:`}${signalId}`,
      kind: "INCIDENT",
      payload: { incidentId: incident.id, ...(reminder ? { reminder } : {}) },
      occurredAt: incident.lastDetectedAt,
      // 목적지는 장애가 만들어질 때 고정된 값을 그대로 쓴다. 살아 있는 카드를
      // 중간에 다른 채널로 옮기면 그 카드의 수명주기 편집이 끊긴다.
      destinations: notificationDestinations([
        isDestinationKey(incident.destinationKey)
          ? incident.destinationKey
          : "ops-alerts",
      ]),
    },
    db,
  );
}

export async function recordIncident(input: {
  source: string;
  kind: string;
  severity: "warning" | "critical";
  summary: string;
  signalId: string;
  detectedAt: Date;
  appId?: string;
  evidence?: Prisma.InputJsonObject;
}, transaction?: Prisma.TransactionClient): Promise<OperationalIncident> {
  const dedupeKey = `${input.source}:${input.kind}:${input.appId ?? "global"}:${input.signalId}`;
  for (let attempt = 0; ; attempt++) {
    try {
      const write = async (tx: Prisma.TransactionClient) => {
          const signalKey = `incident-observation:${input.source}:${input.kind}:${input.appId ?? "global"}:${input.signalId}`;
          const recorded = await tx.notificationEvent.findUnique({
            where: { dedupeKey: signalKey },
            select: { payload: true },
          });
          const recordedId = (
            recorded?.payload as { incidentId?: string } | undefined
          )?.incidentId;
          if (recordedId) {
            const prior = await tx.operationalIncident.findUniqueOrThrow({
              where: { id: recordedId },
            });
            if (prior.status !== "RECOVERED")
              await enqueueIncident(prior, input.signalId, tx);
            return prior;
          }
          const seen = await tx.operationalIncident.findUnique({
            where: { dedupeKey },
          });
          // 이미 해결한 같은 신호의 재전송은 새 사건으로 만들지 않는다.
          if (seen?.status === "RECOVERED") return seen;
          const active =
            seen ??
            (await tx.operationalIncident.findFirst({
              where: {
                source: input.source,
                kind: input.kind,
                appId: input.appId ?? null,
                status: { in: ["OPEN", "ACKNOWLEDGED"] },
              },
              orderBy: { firstDetectedAt: "desc" },
            }));
          let incident: OperationalIncident;
          if (active) {
            const changed = await tx.operationalIncident.updateMany({
              where: {
                id: active.id,
                status: { in: ["OPEN", "ACKNOWLEDGED"] },
              },
              data: {
                severity: input.severity,
                summary: input.summary,
                evidence: input.evidence,
                lastDetectedAt: input.detectedAt,
              },
            });
            if (!changed.count) throw Error("INCIDENT_STATE_CHANGED");
            incident = await tx.operationalIncident.findUniqueOrThrow({
              where: { id: active.id },
            });
          } else
            incident = await tx.operationalIncident.create({
              data: {
                dedupeKey,
                appId: input.appId,
                source: input.source,
                kind: input.kind,
                severity: input.severity,
                summary: input.summary,
                evidence: input.evidence,
                destinationKey:
                  input.source === "collection" ? "batch-monitoring" : input.source === "metrics" ? "metric-insights" : "ops-alerts",
                firstDetectedAt: input.detectedAt,
                lastDetectedAt: input.detectedAt,
              },
            });
          await enqueueNotification(
            {
              dedupeKey: signalKey,
              kind: "OPS_ALERT",
              payload: {
                incidentId: incident.id,
                report: {
                  category: "internal",
                  reason: "INCIDENT_SIGNAL_LEDGER",
                },
              },
              destinations: [],
            },
            tx,
          );
          if (active && await reminderDue(active, input.detectedAt, tx)) {
            await enqueueIncident(incident, input.signalId, tx, true);
            return incident;
          }
          const oldSignature = (active?.evidence as Prisma.JsonObject | null)?.failureSignature;
          if (input.source !== "collection" || !active || oldSignature !== input.evidence?.failureSignature)
            await enqueueIncident(incident, input.signalId, tx);
          return incident;
        };
      return transaction ? await write(transaction) : await prisma.$transaction(write, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (
        transaction || attempt >= 3 ||
        (!["P2034", "P2002"].includes(
          (error as { code?: string }).code ?? "",
        ) &&
          (error as Error).message !== "INCIDENT_STATE_CHANGED")
      )
        throw error;
    }
  }
}

export async function recoverIncident(input: {
  source: string;
  kind: string;
  appId?: string;
  signalId: string;
  recoveredAt: Date;
}, db: Pick<Prisma.TransactionClient, "operationalIncident" | "notificationEvent"> = prisma): Promise<OperationalIncident | null> {
  const active = await db.operationalIncident.findFirst({
    where: {
      source: input.source,
      kind: input.kind,
      appId: input.appId ?? null,
      status: { in: ["OPEN", "ACKNOWLEDGED"] },
    },
    orderBy: { firstDetectedAt: "desc" },
  });
  if (!active) return null;
  const incident = await db.operationalIncident.update({
    where: { id: active.id },
    data: {
      status: "RECOVERED",
      recoveredAt: input.recoveredAt,
      lastDetectedAt: input.recoveredAt,
    },
  });
  await enqueueIncident(incident, input.signalId, db);
  return incident;
}

export async function acknowledgeIncident(
  id: string,
  actorUserId: string,
  assignSelf: boolean,
) {
  const incident = await prisma.operationalIncident.findUnique({
    where: { id },
  });
  if (!incident) throw new Error("장애를 찾을 수 없습니다.");
  if (incident.status === "RECOVERED") return incident;
  await prisma.operationalIncident.updateMany({
    where: { id, status: { in: ["OPEN", "ACKNOWLEDGED"] } },
    data: {
      status: "ACKNOWLEDGED",
      acknowledgedBy: incident.acknowledgedBy ?? actorUserId,
      acknowledgedAt: incident.acknowledgedAt ?? new Date(),
      ...(assignSelf ? { assignedUserId: actorUserId } : {}),
    },
  });
  return prisma.operationalIncident.findUniqueOrThrow({ where: { id } });
}

/** 다른 주문의 성공을 복구로 추정하지 않고 권한 있는 운영자가 해결을 기록한다. */
export async function resolveIncident(
  id: string,
  actorUserId: string,
  expectedLastDetectedAt?: Date,
) {
  return prisma.$transaction(async (tx) => {
    const incident = await tx.operationalIncident.findUniqueOrThrow({
      where: { id },
    });
    if (incident.status === "RECOVERED") return incident;
    const evidence =
      incident.evidence &&
      typeof incident.evidence === "object" &&
      !Array.isArray(incident.evidence)
        ? incident.evidence
        : {};
    const changed = await tx.operationalIncident.updateMany({
      where: {
        id,
        status: { in: ["OPEN", "ACKNOWLEDGED"] },
        lastDetectedAt: expectedLastDetectedAt ?? incident.lastDetectedAt,
      },
      data: {
        status: "RECOVERED",
        recoveredAt: new Date(),
        evidence: {
          ...evidence,
          resolutionSource: "operator",
          resolvedBy: actorUserId,
        },
      },
    });
    if (!changed.count)
      throw Error(
        "장애에 새 관측이 추가됐습니다. 최신 내용을 확인한 뒤 다시 해결 처리하세요.",
      );
    const updated = await tx.operationalIncident.findUniqueOrThrow({
      where: { id },
    });
    await tx.auditLog.create({
      data: {
        actorLogin: `slack:${actorUserId}`,
        action: "incident.resolved",
        entityType: "operational_incident",
        entityId: id,
        payload: { source: "operator" },
      },
    });
    return updated;
  });
}
