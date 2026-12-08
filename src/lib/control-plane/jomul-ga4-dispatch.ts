const seoulDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul", dateStyle: "short" });
const readbackWindowMs = 15 * 60_000;

export interface JomulGa4Config {
  daily?: boolean;
  manualDate?: string;
  pilotAt?: string;
}

export interface JomulGa4Slot {
  key: string;
  scheduledFor: Date;
}

export type JomulGa4Result =
  | { status: "dispatching" | "readback_required" }
  | { status: "dispatched"; runId: number }
  | { status: "failed"; runId: number; reason?: "duplicate_runs" }
  | { status: "completed"; runId: number; artifactId: number };

export function jomulGa4Date(now: Date) {
  return seoulDate.format(now);
}

export function jomulGa4Slot(config: JomulGa4Config, now: Date, manual: boolean): JomulGa4Slot | null {
  const date = jomulGa4Date(now);
  if (manual) {
    if (config.manualDate !== date) return null;
    return {
      key: "jomul-ga4-vzyx-manual-" + date,
      scheduledFor: new Date(date + "T00:00:00+09:00"),
    };
  }

  const scheduledFor = config.daily
    ? new Date(date + "T01:07:00+09:00")
    : new Date(config.pilotAt ?? "");
  const elapsed = now.getTime() - scheduledFor.getTime();
  if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed >= readbackWindowMs) return null;
  if (jomulGa4Date(scheduledFor) !== date) return null;
  return { key: "jomul-ga4-vzyx-" + date, scheduledFor };
}

interface JomulGa4Ports {
  reserve(): Promise<{ created: boolean; previous: JomulGa4Result }>;
  dispatch(): Promise<number>;
  readback(runId?: number): Promise<JomulGa4Result | null>;
  save(result: JomulGa4Result): Promise<void>;
}

export async function reconcileJomulGa4(slot: JomulGa4Slot, ports: JomulGa4Ports): Promise<JomulGa4Result> {
  if (!/^jomul-ga4-vzyx-(?:manual-)?\d{4}-\d{2}-\d{2}$/u.test(slot.key)) throw Error("JOMUL_GA4_SLOT_INVALID");
  const { created, previous } = await ports.reserve();
  if (!created) {
    if (previous.status === "completed" || previous.status === "failed") return previous;
    const observed = await ports.readback("runId" in previous ? previous.runId : undefined);
    if (!observed) return previous;
    await ports.save(observed);
    return observed;
  }
  let result: JomulGa4Result;
  try {
    result = { status: "dispatched", runId: await ports.dispatch() };
  } catch {
    result = { status: "readback_required" };
  }
  await ports.save(result);
  return result;
}
