"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import {
  PlatformAccessError,
  requireAdminAccess,
  requireAppWriteAccess,
} from "@/lib/platform/access";
import { createIssue } from "@/lib/github/write";
import { upsertIssue } from "@/lib/sync/mirror";
import { toggleApprovalCore } from "@/lib/core/approvals";
import { HIDDEN_APP_ERROR, visibleAppWhere } from "@/lib/domain/app-visibility";

export interface PlanningIntake {
  repoFullName: string;
  title: string;
  summary: string;
  market?: string;
  priority?: string;
  owner?: string;
  agent?: string;
  intakeState?: string;
  target?: string;
  verification?: string;
  labels: string[];
}

// seorilabs_execution_task.yml 필드 1:1 매칭 본문 + 멱등 마커.
function renderBody(input: PlanningIntake, clientReqId: string): string {
  const rows = [
    ["App/Repo", input.repoFullName],
    ["Market", input.market],
    ["Priority", input.priority],
    ["Owner", input.owner],
    ["Agent", input.agent],
    ["Intake State", input.intakeState],
    ["Target", input.target],
    ["Verification", input.verification],
  ].filter(([, v]) => v);

  const meta = rows.map(([k, v]) => `- **${k}**: ${v}`).join("\n");
  return [
    input.summary.trim(),
    "",
    "---",
    meta,
    "",
    `<!-- bo:req=${clientReqId} -->`,
    "_백오피스 기획 인테이크에서 생성됨._",
  ].join("\n");
}

// 기획 입력 폼 → GitHub 이슈 생성 → 즉시 미러(webhook 으로 재수렴).
export async function createPlanningIssue(
  input: PlanningIntake,
): Promise<{ ok: true; number: number; htmlUrl: string } | { ok: false; error: string }> {
  const app = await prisma.app.findFirst({
    where: { repoFullName: input.repoFullName, ...visibleAppWhere },
    select: { id: true, repoFullName: true },
  });
  if (!app) throw new Error(HIDDEN_APP_ERROR);
  let login: string;
  try {
    ({ login } = await requireAppWriteAccess(app.id));
  } catch (error) {
    // GitHub에 보내기 전에 거절됐다는 것을 등록 결과를 모르는 상황과 구분해 알린다.
    if (error instanceof PlatformAccessError) return { ok: false, error: error.message };
    throw error;
  }
  const body = renderBody(input, randomUUID());

  const created = await createIssue({
    repoFullName: app.repoFullName,
    title: input.title,
    body,
    labels: input.labels,
  });

  await upsertIssue(app.repoFullName, {
    number: created.number,
    node_id: created.node_id,
    title: created.title,
    state: created.state,
    state_reason: created.state_reason ?? null,
    body: created.body ?? null,
    user: created.user ? { login: created.user.login } : null,
    assignees: (created.assignees ?? []).map((a) => ({ login: a.login })),
    labels: created.labels,
    milestone: created.milestone ? { title: created.milestone.title } : null,
    created_at: created.created_at,
    updated_at: created.updated_at,
  });

  await prisma.auditLog.create({
    data: {
      actorLogin: login,
      action: "issue.create",
      entityType: "IssueMirror",
      entityId: created.node_id,
      payload: { repo: app.repoFullName, number: created.number },
    },
  });

  revalidatePath("/issues");
  revalidatePath("/plan");
  return { ok: true, number: created.number, htmlUrl: created.html_url };
}

// 승인 게이트 토글 (approval:planning | approval:release).
export async function toggleApproval(input: {
  issueId: string;
  gate: "planning" | "release";
  on: boolean;
  reason?: string;
}): Promise<{ ok: boolean }> {
  const issue = await prisma.issueMirror.findUnique({
    where: { id: input.issueId },
    select: { appId: true, repoFullName: true },
  });
  if (!issue) throw new Error("이슈를 찾을 수 없습니다.");
  const appId =
    issue.appId ??
    (
      await prisma.app.findUnique({
        where: { repoFullName: issue.repoFullName },
        select: { id: true },
      })
    )?.id;
  // 앱에 속하지 않는 인프라 저장소의 승인은 앱 소유권으로 판단할 수 없어 관리자만 처리한다.
  const { login } = appId
    ? await requireAppWriteAccess(appId)
    : await requireAdminAccess();
  await toggleApprovalCore({ ...input, actorLabel: `@${login}` });
  revalidatePath("/approvals");
  revalidatePath("/issues");
  return { ok: true };
}
