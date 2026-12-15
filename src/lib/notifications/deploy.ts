import { deliverApproval } from "@/lib/deployment-approvals/delivery";
import type { NotificationKind, Prisma, ReleaseMarket } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { incidentShouldMention } from "@/lib/notifications/mention-policy";
import {
  editNotification,
  sendNotification,
  fileReceipt,
  messagePageReceipts,
  deletedMessageReplacement,
  type MessageActionRow,
  type DeliveryResult,
  type MessageOptions,
} from "@/lib/notifications/channel";
import { storedPresentation } from "@/lib/slack/presentation";
import { messageRender, type MessageRender } from "@/lib/notifications/format";
import { editablePayload, senderBotToken } from "@/lib/notifications/sender";
import {
  issueThreadPayload,
} from "@/lib/notifications/issue-thread";
import { appEventThreadPayload } from "@/lib/platform/app-event-thread";
import { env } from "@/lib/env";
import {
  drainNotifications,
  type DeliveryOverrideResult,
} from "@/lib/notifications/outbox";
import {
  renderDeployStatusCard,
  deployCardComponents,
  deployCompletionPayload,
  isReleaseTag,
  type AppStoreReviewCardState,
  type DeployCompletionPayload,
} from "@/lib/notifications/deploy-format";
import {
  marketingVersionFromTag,
  readAppStoreReviewStatus,
} from "@/lib/app-store/submit";
import {
  incidentComponents,
  incidentDeliveryMode,
  incidentRender,
} from "@/lib/notifications/incidents";

/**
 * 이 배포가 이어 써야 할 카드 메시지.
 *
 * 한 마켓·버전의 배포는 실행이 여러 개로 갈린다(업로드 → 프로덕션 승격, 재시도, 태그 push 와
 * 명시 dispatch 중복). 실행마다 ReleaseRecord 가 따로 생기므로 releaseRecordId 로만 찾으면
 * 그때마다 새 카드가 채널에 쌓인다. 같은 앱·마켓·버전의 카드는 하나로 유지한다.
 */
async function previousReleaseMessage(
  release: { appId: string; market: ReleaseMarket; version: string },
  destinationKey: string,
) {
  const siblings = await prisma.releaseRecord.findMany({
    where: {
      appId: release.appId,
      market: release.market,
      version: release.version,
    },
    select: { id: true },
  });
  if (siblings.length === 0) return null;
  const delivery = await prisma.notificationDelivery.findFirst({
    where: {
      provider: "SLACK",
      destinationKey,
      status: "SENT",
      providerMessageId: { not: null },
      event: {
        OR: siblings.map((s) => ({
          dedupeKey: { startsWith: `deploy:${s.id}:` },
        })),
      },
    },
    // 가장 최근 카드를 이어 쓴다. 사람이 카드를 지워 edit 이 10008 로 실패하면 새로 보내고,
    // 다음 갱신은 그 새 카드를 집어 자기 복구된다. 가장 오래된 것을 고르면 지워진 메시지를
    // 계속 편집 시도하다 매번 새 카드를 만든다.
    orderBy: { sentAt: "desc" },
    select: { providerMessageId: true },
  });
  return delivery?.providerMessageId ?? null;
}

/**
 * App Store 심사 단계 라이브 조회. 카드 렌더를 외부 API 가용성에 묶지 않기 위해
 * 실패는 null 로 흘려보내고(버튼은 새로고침만 남는다) 알림 자체는 계속 보낸다.
 */
async function appStoreReviewCardState(
  iosBundle: string | null,
  version: string,
): Promise<AppStoreReviewCardState | null> {
  if (!iosBundle) return null;
  try {
    const status = await readAppStoreReviewStatus({
      bundleId: iosBundle,
      marketingVersion: marketingVersionFromTag(version),
    });
    return {
      appStoreState: status.appStoreState,
      versionEditable: status.versionEditable,
      submissionState: status.submissionState,
      hasSubmissionItem: status.submissionItemId != null,
    };
  } catch (error) {
    console.error(
      "[deploy-card] App Store 심사 상태 조회 실패:",
      error instanceof Error ? error.message : error,
    );
    return null;
  }
}

/**
 * 배포 상태 카드의 본문과 액션 버튼. 알림 전달과 카드 버튼 실행 후 재렌더가 공유한다.
 * null = ReleaseRecord 없음.
 */
export interface DeployCardRender {
  render: MessageRender;
  components: MessageActionRow[];
  /** 카드 메시지를 공유하는 단위. 같은 앱·마켓·버전이면 같은 카드다. */
  release: { appId: string; market: ReleaseMarket; version: string };
}

export async function renderDeployCard(
  releaseRecordId: string,
  runUrl?: string,
): Promise<DeployCardRender | null> {
  const release = await prisma.releaseRecord.findUnique({
    where: { id: releaseRecordId },
    select: {
      id: true,
      appId: true,
      version: true,
      market: true,
      status: true,
      track: true,
      workflowName: true,
      workflowRunId: true,
      externalBuildNumber: true,
      updatedAt: true,
      app: {
        select: {
          displayName: true,
          repoFullName: true,
          iosBundle: true,
          playInternalTestUrl: true,
        },
      },
    },
  });
  if (!release) return null;

  // 재렌더 시점에는 알림 payload 가 없으므로 미러된 실행 id 로 링크를 복원한다.
  const resolvedRunUrl =
    runUrl ??
    (release.workflowRunId != null
      ? `https://github.com/${release.app.repoFullName}/actions/runs/${release.workflowRunId}`
      : undefined);

  // 태그가 없으면 어차피 버튼을 달지 않는다. ASC 를 헛되이 호출하지 않는다.
  const actionable =
    release.status === "SUCCEEDED" && isReleaseTag(release.version);
  const review =
    actionable && release.market === "APPSTORE"
      ? await appStoreReviewCardState(release.app.iosBundle, release.version)
      : null;

  // 같은 태그의 승격 배포가 이미 있으면(진행 중·성공) 승격 버튼을 다시 달지 않는다.
  // 실패한 승격은 재시도할 수 있어야 하므로 세지 않는다.
  const promotionRequested =
    actionable &&
    release.market === "PLAY" &&
    (await prisma.releaseRecord.count({
      where: {
        appId: release.appId,
        market: "PLAY",
        version: release.version,
        track: "production",
        status: { in: ["PENDING", "IN_PROGRESS", "SUCCEEDED"] },
      },
    })) > 0;

  return {
    release: {
      appId: release.appId,
      market: release.market,
      version: release.version,
    },
    render: renderDeployStatusCard({
      displayName: release.app.displayName,
      version: release.version,
      market: release.market,
      status: release.status,
      track: release.track,
      workflowName: release.workflowName,
      externalBuildNumber: release.externalBuildNumber,
      runUrl: resolvedRunUrl,
      updatedAt: release.updatedAt,
    }),
    components: deployCardComponents({
      releaseRecordId: release.id,
      market: release.market,
      status: release.status,
      version: release.version,
      promotionRequested,
      review,
      internalTestUrl: release.app.playInternalTestUrl,
    }),
  };
}

/**
 * 이 카드 메시지를 더 이어 쓸 수 없는가. 그러면 편집을 포기하고 새 카드를 보낸다.
 *
 * - 10008: 사람이 카드를 지웠다.
 * - 403: 다른 봇 정체가 올린 메시지라 우리가 편집할 수 없다. 봇 앱이 바뀌었거나
 *   과거 다른 정체가 같은 앱·마켓·버전의 카드를 올린 경우다. 실측: slotmachine
 *   untagged PLAY 카드가 이 이유로 dead letter 4건(2026-08-25·08-29).
 *
 * 둘 다 재시도로 풀리지 않는다. 새 카드를 보내면 다음 갱신이 그 카드를 집어 자기
 * 복구된다(previousReleaseMessage 가 가장 최근 카드를 고른다).
 */
export function isUnreusableCard(result: {
  error?: string;
}): boolean {
  return result.error === "message_not_found";
}

async function deliverDeployCompletion(
  payload: DeployCompletionPayload,
  destinationKey: string,
  knownMessageId: string | null,
  deliveryOptions: MessageOptions,
): Promise<DeliveryOverrideResult> {
  const card = await renderDeployCard(payload.releaseRecordId, payload.runUrl);
  if (!card) return { ok: false, error: "release record not found" };
  const options = { ...deliveryOptions, components: card.components, embed: card.render.embed };
  const messageId = knownMessageId ?? await previousReleaseMessage(card.release, destinationKey);
  if (messageId) {
    const edited = await editNotification(
      destinationKey,
      messageId,
      card.render.text,
      options,
    );
    if (edited.ok || !isUnreusableCard(edited)) return edited;
  }
  return sendNotification(destinationKey, card.render.text, options);
}

function attachmentFromPayload(payload: Prisma.JsonValue) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    return undefined;
  const value = (payload as Prisma.JsonObject).attachment;
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const item = value as Prisma.JsonObject;
  return typeof item.filename === "string" &&
    typeof item.contentType === "string" &&
    typeof item.base64 === "string"
    ? {
        filename: item.filename,
        contentType: item.contentType,
        base64: item.base64,
      }
    : undefined;
}

function componentsFromPayload(
  payload: Prisma.JsonValue,
): MessageActionRow[] | undefined {
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    return undefined;
  const value = (payload as Prisma.JsonObject).components;
  return Array.isArray(value)
    ? (value as unknown as MessageActionRow[]).slice(0, 5)
    : undefined;
}

/**
 * 이슈 알림 메시지의 쓰레드에 맥락(본문·댓글·PR)을 남긴다.
 *
 * 부모 알림이 아직 안 나갔으면 붙일 곳이 없으므로 실패로 돌려 재시도에 맡긴다
 * (같은 webhook 요청에서 둘 다 enqueue 되므로 보통 다음 drain 에서 해소된다).
 * 쓰레드는 원본 메시지에서 시작하므로 ID 가 메시지 ID 와 같아 따로 저장하지 않는다.
 */
async function deliverIssueThread(
  payload: Prisma.JsonValue,
  destinationKey: string,
  messageId: string | null,
  deliveryOptions: MessageOptions,
): Promise<DeliveryOverrideResult> {
  const thread = issueThreadPayload(payload);
  if (!thread) return { ok: false, error: "invalid issue thread payload" };
  const parent = await prisma.notificationDelivery.findFirst({
    where: {
      provider: "SLACK",
      destinationKey,
      status: "SENT",
      deletedAt: null,
      providerMessageId: { not: null },
      event: { dedupeKey: thread.parentDedupeKey },
    },
    select: { providerMessageId: true },
  });
  if (!parent?.providerMessageId)
    return { ok: false, error: "부모 이슈 알림 발송 대기 중" };
  return editOrSend(destinationKey,messageId,thread.text,{
    ...deliveryOptions,plain:thread.plain,attachment:thread.attachment,replyToMessageId:parent.providerMessageId,
    presentation:storedPresentation((payload as Prisma.JsonObject).presentation),
  });
}

/**
 * 앱 이벤트 댓글을 쓰레드에 단다.
 *
 * 그날·그 앱의 첫 이벤트가 만든 부모 메시지(본메시지) 아래에 댓글로 싣는다.
 * 부모가 아직 안 나갔으면 붙일 곳이 없으므로 실패로 돌려 재시도에 맡긴다
 * (부모와 댓글 알림이 같은 대기열에 들어가므로 보통 다음 drain 에서 해소된다).
 */
async function deliverAppEventReply(
  kind: NotificationKind,
  payload: Prisma.JsonValue,
  destinationKey: string,
  deliveryOptions: MessageOptions,
): Promise<DeliveryOverrideResult> {
  const thread = appEventThreadPayload(payload);
  if (!thread) return { ok: false, error: "invalid app event thread payload" };
  const parent = await prisma.notificationDelivery.findFirst({
    where: {
      provider: "SLACK",
      destinationKey: thread.destinationKey,
      status: "SENT",
      deletedAt: null,
      providerMessageId: { not: null },
      event: { dedupeKey: thread.parentDedupeKey },
    },
    select: { providerMessageId: true },
  });
  if (!parent?.providerMessageId)
    return { ok: false, error: "부모 앱이벤트 알림 발송 대기 중" };
  const render = messageRender(kind, payload);
  if (!render) return { ok: false, error: "알림 payload 형식 오류" };
  // 댓글이므로 부모와 달리 같은 메시지를 편집하지 않는다. 게시 결과가 불명확하면
  // 재게시하지 않는다(기존 영수증 규칙).
  return sendNotification(destinationKey, render.text, {
    ...deliveryOptions,
    ...(render.plain ? { plain: true } : {}),
    ...(render.presentation ? { presentation: render.presentation } : {}),
    ...(!render.plain && render.embed ? { embed: render.embed } : {}),
    replyToMessageId: parent.providerMessageId,
  });
}

/**
 * providerMessageId 가 있으면 그 메시지를 고치고, 사람이 지웠으면(10008) 새로 만든다.
 *
 * 이 판단을 호출부마다 복사하면 한 곳만 고쳐지고 나머지가 같은 카드를 새로 만든다.
 * 10008 외의 실패는 그대로 돌려준다 — 일시적 오류에 새 메시지를 만들면 중복이 남는다.
 */
async function editOrSend(
  destinationKey: string,
  providerMessageId: string | null,
  text: string,
  options: MessageOptions = {},
): Promise<DeliveryResult> {
  if (providerMessageId) {
    const edited = await editNotification(
      destinationKey,
      providerMessageId,
      text,
      options,
    );
    if (edited.ok || edited.error !== "message_not_found")
      return edited;
    options = deletedMessageReplacement(options);
  }
  return sendNotification(destinationKey, text, options);
}

export async function drainAllNotifications(limit = 30) {
  if (!env.slackEnabled()) return {processed:0,sent:0,deadLetter:0};
  return drainNotifications(
    limit,
    async ({ kind, destinationKey, payload, providerMessageId, deliveryId, providerReceipt }) => {
      let receipt: Prisma.JsonObject = providerReceipt && typeof providerReceipt === "object" && !Array.isArray(providerReceipt) ? providerReceipt as Prisma.JsonObject : {};
      const save = async () => { await prisma.notificationDelivery.update({where:{id:deliveryId},data:{providerReceipt:receipt as Prisma.InputJsonObject}}); };
      const deliveryOptions: MessageOptions = {
        receipt:fileReceipt(receipt.file),
        pages:messagePageReceipts(receipt.pages),
        persistPages:async pages => {receipt={...receipt,pages:JSON.parse(JSON.stringify(pages))};await save();},
        persistReceipt:async file => { receipt = {...receipt,file:JSON.parse(JSON.stringify(file)) as Prisma.JsonObject}; await save(); },
        beforeCreate:async () => { if (receipt.postState === "STARTED") return false; receipt = {...receipt,postState:"STARTED"}; delete receipt.postedMessageId; await save(); return true; },
        created:async result => { if (result.ok && result.messageId) receipt = {...receipt,postState:"CONFIRMED",postedMessageId:result.messageId}; else if (result.error !== "SLACK_DELIVERY_OUTCOME_UNKNOWN") delete receipt.postState; await save(); },
      };
      providerMessageId ??= typeof receipt.postedMessageId === "string" ? receipt.postedMessageId : null;
      if (
        payload &&
        typeof payload === "object" &&
        !Array.isArray(payload) &&
        typeof payload.deploymentApprovalId === "string"
      ) {
        return deliverApproval(
          payload,
          destinationKey,
          providerMessageId,
          undefined,
          undefined,
          deliveryOptions,
        ).catch(() => ({ ok: false, error: "플랫폼 승인 카드 전송 실패" }));
      }
      if (kind === "DEPLOY_COMPLETION") {
        const deploy = deployCompletionPayload(payload);
        if (!deploy)
          return { ok: false, error: "invalid deploy notification payload" };
        return deliverDeployCompletion(deploy, destinationKey, providerMessageId, deliveryOptions).catch(
          (error) => ({
            ok: false,
            error: error instanceof Error ? error.message : "unknown error",
          }),
        );
      }
      if (kind === "INCIDENT") {
        const incidentId =
          payload && typeof payload === "object" && !Array.isArray(payload)
            ? (payload as Prisma.JsonObject).incidentId
            : null;
        if (typeof incidentId !== "string")
          return { ok: false, error: "invalid incident payload" };
        const incident = await prisma.operationalIncident.findUnique({
          where: { id: incidentId },
        });
        if (!incident) return { ok: false, error: "incident not found" };
        if (incident.source === "collection" && incident.status === "RECOVERED" && !incident.providerMessageId) return {ok:true};
        // 재알림은 새 메시지로 보낸다. 보내기 전에 복구됐으면 기존 메시지의 해결 표시로 충분하다.
        const reminder = (payload as Prisma.JsonObject).reminder === true;
        if (reminder && incident.status === "RECOVERED" && !providerMessageId) return { ok: true };
        const card = incidentRender(incident);
        const options = {
          ...deliveryOptions,
          alertRoleId: incidentShouldMention(incident)
            ? env.operatorRoleMention("release_ops")
            : undefined,
          components: incidentComponents(incident),
          embed: card.embed,
        };
        const deliveryMode = incidentDeliveryMode(providerMessageId ?? (!reminder && incident.messageProvider === "SLACK" ? incident.providerMessageId : null));
        let result =
          deliveryMode.kind === "edit"
            ? await editNotification(
                destinationKey,
                deliveryMode.messageId,
                card.text,
                options,
              )
            : null;
        if (
          !result ||
          (!result.ok &&
            result.error === "message_not_found")
        ) {
          result = await sendNotification(destinationKey, card.text, options);
        }
        if (
          result.ok &&
          result.messageId &&
          result.messageId !== incident.providerMessageId
        ) {
          await prisma.operationalIncident.update({
            where: { id: incident.id },
            data: { providerMessageId: result.messageId, messageProvider:"SLACK" },
          });
        }
        return result;
      }
      // 쓰레드 게시와 본메시지 갱신은 kind 가 아니라 payload 로 구분한다.
      // NotificationKind 는 MySQL ENUM 이라 값 추가에 ALTER MODIFY 가 필요한데
      // expand-only 게이트가 막는다.
      if (appEventThreadPayload(payload))
        return deliverAppEventReply(kind, payload, destinationKey, deliveryOptions);
      if (issueThreadPayload(payload))
        return deliverIssueThread(payload, destinationKey, providerMessageId, deliveryOptions);
      const render = messageRender(kind, payload);
      if (!render) return { ok: false, error: "알림 payload 형식 오류" };
      let generatedAttachment;
      const object =
        payload && typeof payload === "object" && !Array.isArray(payload)
          ? (payload as Prisma.JsonObject)
          : null;
      if (
        object?.rankReport
      ) {
        try {
          const { rankSlackSvg } = await import("@/lib/market/rank-report");
          const sharp = (await import("sharp")).default;
          const bytes = await sharp(
            Buffer.from(
              rankSlackSvg(
                object.rankReport as unknown as import("@/lib/market/rank-report").RankReport,
              ),
            ),
          )
            .png()
            .toBuffer();
          generatedAttachment = {
            filename: "search-rank-report.png",
            contentType: "image/png",
            base64: bytes.toString("base64"),
          };
        } catch {
          console.error(
            "[notification] 검색 순위 이미지 생성 실패 · 본문과 고정 보고서 발송 유지",
          );
        }
      }
      if (
        object?.chart === "org-trend" &&
        typeof object.refDate === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(object.refDate)
      ) {
        try {
          const { operationsChart } = await import(
            "@/lib/report/operations-chart"
          );
          generatedAttachment = await operationsChart(
            object.refDate,
            object.weekly === true,
          );
        } catch {
          console.error("[notification] PNG 생성 실패 - 본문 발송 유지");
        }
      }
      const options = {
        ...deliveryOptions,
        attachment: generatedAttachment ?? attachmentFromPayload(payload),
        components: componentsFromPayload(payload),
        inlineImage: (generatedAttachment ?? attachmentFromPayload(payload))?.contentType === "image/png",
        // 재무 리포트처럼 발신자가 지정된 알림은 그 봇 정체로 나간다.
        botToken: senderBotToken(payload),
        ...(render.presentation ? {presentation:render.presentation} : {}),
        ...(render.plain ? { plain: true } : { embed: render.embed }),
      };
      // 신규 계정 요약과 정정 가능한 일일 보고서는 같은 카드를 계속 갱신한다.
      // 수치가 늦게 바뀌었는데 새 메시지를 보내면 어느 쪽이 맞는지 읽는 사람이 모른다.
      if (kind === "IDENTITY_SUMMARY" || editablePayload(payload)) {
        return editOrSend(
          destinationKey,
          providerMessageId,
          render.text,
          options,
        );
      }
      return editOrSend(destinationKey, providerMessageId, render.text, options);
    },
  );
}
