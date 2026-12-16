import { NextRequest, NextResponse } from "next/server";
import { verifyStaticToken } from "@/lib/security";
import { parseMetricDay } from "@/lib/analytics/metric-day";
import { correctDailyReport } from "@/lib/report/daily-publication";

// 지정한 하루의 발행본만 재처리한다. 최근 8일의 야간 정정은 메모리를 많이 써서
// 웹이 아니라 전용 작업(k8s/report-correction-cronjob.yaml)이 실행한다.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  if (!verifyStaticToken(req.headers.get("x-admin-token"), process.env.INTERNAL_ADMIN_TOKEN)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const day = parseMetricDay(req.nextUrl.searchParams.get("day"));
  if (day === null) {
    return NextResponse.json({ error: "day 는 YYYY-MM-DD 형식이어야 합니다." }, { status: 400 });
  }
  try {
    return NextResponse.json({ ok: true, ...(await correctDailyReport(new Date(), day)) });
  } catch (error) {
    console.error("[admin/metric-highlights/reconcile] 실패:", error);
    return NextResponse.json({ error: "org report reconcile failed" }, { status: 500 });
  }
}
