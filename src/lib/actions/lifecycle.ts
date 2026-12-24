"use server";

import { revalidatePath } from "next/cache";
import type { Lifecycle, AppStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { recordTransition } from "@/lib/sync/transition";
import { setAppStatusCore } from "@/lib/core/app-status";
import { requireAppWriteAccess } from "@/lib/platform/access";

// 보드에서 수동 라이프사이클 전이.
export async function transitionApp(
  appId: string,
  to: Lifecycle,
): Promise<{ ok: boolean }> {
  const actor = await requireAppWriteAccess(appId);

  const changed = await recordTransition({
    appId: actor.appId,
    to,
    source: "BACKOFFICE",
    actorLogin: actor.login,
    reason: "수동 전이(보드)",
    signalRef: "manual",
  });

  if (changed) {
    await prisma.auditLog.create({
      data: {
        actorLogin: actor.login,
        action: "stage.transition",
        entityType: "App",
        entityId: actor.appId,
        payload: { to },
      },
    });
    // 다음 단계 에이전트 제안(넛지). 응답 블로킹 안 하도록 fire-and-forget.
  }

  revalidatePath("/board");
  revalidatePath("/");
  revalidatePath(`/apps/${actor.appId}`);
  return { ok: changed };
}

// 앱 운영 상태 변경(자동 운영 중지/재개). 비활성 복구는 관리자 서비스로 요청한다.
export async function setAppStatus(
  appId: string,
  status: AppStatus,
): Promise<{ ok: boolean }> {
  const actor = await requireAppWriteAccess(appId);
  const r = await setAppStatusCore({
    idOrSlug: actor.appId,
    status,
    actorLogin: actor.login,
  });
  revalidatePath("/");
  revalidatePath("/board");
  revalidatePath("/releases");
  revalidatePath(`/apps/${actor.appId}`);
  return { ok: Boolean(r) };
}
