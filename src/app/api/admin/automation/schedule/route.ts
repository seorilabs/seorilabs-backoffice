import { NextResponse } from "next/server";

import { requeueExpiredLeases } from "@/lib/control-plane/agent-queue";
import { reconcileAutomationScheduler } from "@/lib/control-plane/automation-service";
import { runJomulGa4Dispatch } from "@/lib/control-plane/jomul-ga4-dispatch-runtime";
import { verifyStaticToken } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function ga4Failure(error: unknown) {
  const code = error instanceof Error && /^(JOMUL_GA4|FLEET_GITHUB)_[A-Z_]+$/u.test(error.message)
    ? error.message
    : "JOMUL_GA4_RUNTIME_ERROR";
  console.warn("JOMUL_GA4_VZYX", { status: "error", code });
  return { status: "error", code } as const;
}

export async function POST(request: Request) {
  if (!verifyStaticToken(request.headers.get("x-admin-token"), process.env.INTERNAL_ADMIN_TOKEN)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const now = new Date();
  if (request.headers.get("x-jomul-ga4-pilot") === "manual") {
    try {
      const ga4 = await runJomulGa4Dispatch(now, true);
      if (ga4.status === "outside_window") {
        return NextResponse.json({ ok: false, ga4 }, { status: 409 });
      }
      return NextResponse.json({ ok: true, ga4 });
    } catch (error) {
      return NextResponse.json({ ok: false, ga4: ga4Failure(error) }, { status: 500 });
    }
  }
  await requeueExpiredLeases(now);
  const [result, ga4] = await Promise.all([
    reconcileAutomationScheduler({ now }),
    runJomulGa4Dispatch(now, false).catch(ga4Failure),
  ]);
  if (ga4.status !== "outside_window" && ga4.status !== "error") console.info("JOMUL_GA4_VZYX", ga4);
  return NextResponse.json({ ok: true, result, ga4 });
}
