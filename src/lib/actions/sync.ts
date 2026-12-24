"use server";

import { revalidatePath } from "next/cache";
import { reconcileAll, type ReconcileRunResult } from "@/lib/sync/backfill";
import { seedRegistry, type SeedRegistryResult } from "@/lib/seed/registry";
import { requireAdminAccess } from "@/lib/platform/access";
import { prisma } from "@/lib/prisma";

// 실행이 중간에 끊겨도 누가 시작했는지 남도록 실행 전에 기록한다.
async function recordRequest(
  actorLogin: string,
  action: "sync.reconcile.requested" | "sync.registry-seed.requested",
): Promise<void> {
  await prisma.auditLog.create({ data: { actorLogin, action, entityType: "Organization" } });
}

// /settings 의 "전체 리싱크" 버튼.
export async function reconcileNow(): Promise<ReconcileRunResult> {
  const actor = await requireAdminAccess();
  await recordRequest(actor.login, "sync.reconcile.requested");
  const result = await reconcileAll();
  if (!result.ok) return result;
  revalidatePath("/settings");
  revalidatePath("/");
  return result;
}

// /settings 의 "레지스트리 시드/재스캔" 버튼.
export async function seedRegistryAction(): Promise<SeedRegistryResult> {
  const actor = await requireAdminAccess();
  await recordRequest(actor.login, "sync.registry-seed.requested");
  const result = await seedRegistry({ backfill: true });
  if (!result.ok) return result;
  revalidatePath("/");
  revalidatePath("/board");
  revalidatePath("/settings");
  return result;
}
