const seoulDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul", dateStyle: "short" });
const readbackWindowMs = 15 * 60_000;
export const ga4Targets = {
  jomul: {
    title: "Jomul GA4 aggregate",
    dailyTime: "01:07",
    configPath: "/var/run/config/jomul-ga4-dispatch/config.json",
  },
  bloomhand: {
    title: "Bloomhand GA4 aggregate",
    dailyTime: "13:07",
    configPath: "/var/run/config/ga4-dispatch/bloomhand.json",
  },
  vernhald: {
    title: "Vernhald GA4 aggregate",
    dailyTime: "13:17",
    configPath: "/var/run/config/ga4-dispatch/vernhald.json",
  },
} as const;

export type Ga4Target = keyof typeof ga4Targets;

export function isGa4Target(value: string): value is Ga4Target {
  return Object.hasOwn(ga4Targets, value);
}

export interface Ga4Config {
  daily?: boolean;
  manualDate?: string;
  pilotAt?: string;
}

export interface Ga4Slot {
  key: string;
  scheduledFor: Date;
}

export type Ga4Result =
  | { status: "dispatching" | "readback_required" }
  | { status: "dispatched"; runId: number }
  | { status: "failed"; runId: number; reason?: "duplicate_runs" }
  | { status: "completed"; runId: number; artifactId: number };

function ga4Date(now: Date) {
  return seoulDate.format(now);
}

export function ga4Slot(app: Ga4Target, config: Ga4Config, now: Date, manual: boolean): Ga4Slot | null {
  const date = ga4Date(now);
  const prefix = app + "-ga4-vzyx-";
  if (manual) {
    if (config.manualDate !== date) return null;
    return {
      key: prefix + "manual-" + date,
      scheduledFor: new Date(date + "T00:00:00+09:00"),
    };
  }

  const scheduledFor = config.daily
    ? new Date(date + "T" + ga4Targets[app].dailyTime + ":00+09:00")
    : new Date(config.pilotAt ?? "");
  const elapsed = now.getTime() - scheduledFor.getTime();
  if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed >= readbackWindowMs) return null;
  if (ga4Date(scheduledFor) !== date) return null;
  return { key: prefix + date, scheduledFor };
}

interface Ga4RunIdentity {
  workflow_id: number;
  event: string;
  head_branch: string | null;
  display_title: string;
  actor?: { login: string } | null;
  created_at: string;
}

export function matchesGa4Run(app: Ga4Target, workflowId: number, key: string, run: Ga4RunIdentity) {
  const createdAt = new Date(run.created_at);
  return run.workflow_id === workflowId
    && run.event === "workflow_dispatch"
    && run.head_branch === "main"
    && run.display_title === ga4Targets[app].title + " [" + key + "]"
    && run.actor?.login === "seorilabs-backoffice[bot]"
    && Number.isFinite(createdAt.getTime())
    && ga4Date(createdAt) === key.slice(-10);
}

export async function runGa4Dispatches<Result, Failure>(
  run: (app: Ga4Target) => Promise<Result>,
  onError: (app: Ga4Target, error: unknown) => Failure,
): Promise<Record<Ga4Target, Result | Failure>> {
  async function attempt(app: Ga4Target) {
    try {
      return await run(app);
    } catch (error) {
      return onError(app, error);
    }
  }

  const [jomul, bloomhand, vernhald] = await Promise.all([
    attempt("jomul"), attempt("bloomhand"), attempt("vernhald"),
  ]);
  return { jomul, bloomhand, vernhald };
}

interface Ga4Ports {
  reserve(): Promise<{ created: boolean; previous: Ga4Result }>;
  dispatch(): Promise<number>;
  readback(runId?: number): Promise<Ga4Result | null>;
  save(result: Ga4Result): Promise<void>;
}

export async function reconcileGa4(app: Ga4Target, slot: Ga4Slot, ports: Ga4Ports): Promise<Ga4Result> {
  const prefix = app + "-ga4-vzyx-";
  if (!slot.key.startsWith(prefix) || !/^(?:manual-)?\d{4}-\d{2}-\d{2}$/u.test(slot.key.slice(prefix.length))) {
    throw Error("GA4_SLOT_INVALID");
  }
  const { created, previous } = await ports.reserve();
  if (!created) {
    if (previous.status === "completed" || previous.status === "failed") return previous;
    const observed = await ports.readback("runId" in previous ? previous.runId : undefined);
    if (!observed) return previous;
    await ports.save(observed);
    return observed;
  }
  let result: Ga4Result;
  try {
    result = { status: "dispatched", runId: await ports.dispatch() };
  } catch {
    result = { status: "readback_required" };
  }
  await ports.save(result);
  return result;
}
