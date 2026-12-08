import { NextResponse } from "next/server";

import { requeueExpiredLeases } from "@/lib/control-plane/agent-queue";
import { reconcileAutomationScheduler } from "@/lib/control-plane/automation-service";
import { isGa4Target, runGa4Dispatches, type Ga4Target } from "@/lib/control-plane/ga4-dispatch";
import { runGa4Dispatch } from "@/lib/control-plane/ga4-dispatch-runtime";
import { verifyStaticToken } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function ga4LogName(app: Ga4Target) {
  return app === "jomul" ? "JOMUL_GA4_VZYX" : "GA4_VZYX";
}

function ga4Failure(app: Ga4Target, error: unknown) {
  const code = error instanceof Error && /^(GA4|FLEET_GITHUB)_[A-Z_]+$/u.test(error.message)
    ? error.message
    : "GA4_RUNTIME_ERROR";
  console.warn(ga4LogName(app), { app, status: "error", code });
  return { status: "error", code } as const;
}

export async function POST(request: Request) {
  if (!verifyStaticToken(request.headers.get("x-admin-token"), process.env.INTERNAL_ADMIN_TOKEN)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const now = new Date();
  const legacyManual = request.headers.get("x-jomul-ga4-pilot") === "manual";
  const pilot = request.headers.get("x-ga4-pilot") ?? (legacyManual ? "jomul" : null);
  if (pilot !== null) {
    if (!isGa4Target(pilot)) return NextResponse.json({ error: "invalid ga4 pilot target" }, { status: 400 });
    try {
      const ga4 = await runGa4Dispatch(pilot, now, true);
      if (ga4.status === "outside_window") {
        return NextResponse.json({ ok: false, ga4 }, { status: 409 });
      }
      return NextResponse.json({ ok: true, ga4 });
    } catch (error) {
      return NextResponse.json({ ok: false, ga4: ga4Failure(pilot, error) }, { status: 500 });
    }
  }
  await requeueExpiredLeases(now);
  const [result, { jomul, ...additionalGa4 }] = await Promise.all([
    reconcileAutomationScheduler({ now }),
    runGa4Dispatches((app) => runGa4Dispatch(app, now, false), ga4Failure),
  ]);
  if (jomul.status !== "outside_window" && jomul.status !== "error") console.info("JOMUL_GA4_VZYX", jomul);
  for (const [app, ga4] of Object.entries(additionalGa4)) {
    if (ga4.status !== "outside_window" && ga4.status !== "error") console.info("GA4_VZYX", { app, ...ga4 });
  }
  return NextResponse.json({ ok: true, result, ga4: jomul, additionalGa4 });
}
