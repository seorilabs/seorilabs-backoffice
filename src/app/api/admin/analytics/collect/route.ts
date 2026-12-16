import { NextRequest, NextResponse } from "next/server";
import { verifyStaticToken } from "@/lib/security";
import { collectMetrics, collectionFailedEntirely } from "@/lib/core/analytics-collect";
import { checkMetricConnections } from "@/lib/core/metric-connection-check";
import { parseWindowDays } from "@/lib/ga4/datasets";

// GA4 지표 수집 트리거(CronJob 10:00 KST 이 호출). x-admin-token 보호.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  if (!verifyStaticToken(req.headers.get("x-admin-token"), process.env.INTERNAL_ADMIN_TOKEN)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  let windowDays: number | undefined;
  try {
    windowDays = parseWindowDays(req.nextUrl.searchParams.get("windowDays"));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
  try {
    const now = new Date();
    const result = await collectMetrics(now, { windowDays, runId:req.headers.get("x-collection-run-id")?.match(/^[a-z0-9-]{1,100}$/)?.[0], job:"backoffice-analytics-collect" });
    // 수집 대상에서 빠진 앱은 위 결과에 나타나지 않으므로 매일 따로 확인한다.
    const connections = await checkMetricConnections(now, result.runId);
    // 전 대상 실패는 성공이 아니다. cron 의 curl -fsS 가 잡게 500 으로 낸다.
    if (collectionFailedEntirely(result)) {
      console.error("[admin/analytics/collect] 전 대상 수집 실패:", result.errors);
      return NextResponse.json({ ok: false, ...result, connections }, { status: 500 });
    }
    return NextResponse.json({ ok: true, ...result, connections });
  } catch (e) {
    console.error("[admin/analytics/collect] 실패:", e);
    return NextResponse.json({ error: "collect failed" }, { status: 500 });
  }
}
