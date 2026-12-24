import { NextRequest, NextResponse } from "next/server";
import { sendFinanceReport } from "@/lib/core/finance-report";
import { verifyStaticToken } from "@/lib/security";

// 매일 09:00 KST에 수익 보고와 인프라 비용 보고를 알림 outbox에 넣는다(CronJob이 호출).
// 전달은 notification worker가 한다. 날짜별 dedupeKey라 중복 발화는 같은 메시지를 고친다.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST(request: NextRequest) {
  if (!verifyStaticToken(request.headers.get("x-admin-token"), process.env.INTERNAL_ADMIN_TOKEN)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  try {
    return NextResponse.json({ ok: true, ...(await sendFinanceReport(new Date())) });
  } catch (error) {
    console.error("[admin/finance-report] 실패:", error);
    return NextResponse.json({ error: "finance report failed" }, { status: 500 });
  }
}
