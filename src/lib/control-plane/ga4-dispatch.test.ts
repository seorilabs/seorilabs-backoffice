import assert from "node:assert/strict";
import test from "node:test";

import {
  ga4Slot,
  isGa4Target,
  matchesGa4Run,
  reconcileGa4,
  runGa4Dispatches,
  type Ga4Result,
} from "./ga4-dispatch";

const day = new Date("2026-12-08T16:07:00Z");
const daily = { daily: true };
const expected = {
  key: "jomul-ga4-vzyx-2026-12-09",
  scheduledFor: day,
};
const success = { status: "completed", runId: 42, artifactId: 54 } as const;

test("13시대 등록 게임은 각각 승인된 한국 시각에 집계한다", () => {
  const bloomhandAt = new Date("2026-12-09T04:07:00Z");
  const vernhaldAt = new Date("2026-12-09T04:17:00Z");
  assert.equal(ga4Slot("vernhald", daily, bloomhandAt, false), null);
  assert.equal(ga4Slot("bloomhand", daily, new Date("2026-12-09T04:22:00Z"), false), null);
  assert.deepEqual(ga4Slot("bloomhand", daily, bloomhandAt, false), {
    key: "bloomhand-ga4-vzyx-2026-12-09",
    scheduledFor: bloomhandAt,
  });
  assert.deepEqual(ga4Slot("vernhald", daily, vernhaldAt, false), {
    key: "vernhald-ga4-vzyx-2026-12-09",
    scheduledFor: vernhaldAt,
  });
  assert.deepEqual(ga4Slot("vernhald", { manualDate: "2026-12-09" }, vernhaldAt, true), {
    key: "vernhald-ga4-vzyx-manual-2026-12-09",
    scheduledFor: new Date("2026-12-08T15:00:00Z"),
  });
  assert.equal(ga4Slot("bloomhand", { pilotAt: "2026-12-08T14:58:00Z" }, new Date("2026-12-08T15:01:00Z"), false), null);
});

test("등록된 수동 대상만 허용한다", () => {
  assert.ok(isGa4Target("bloomhand"));
  assert.ok(isGa4Target("vernhald"));
  assert.ok(isGa4Target("jomul"));
  assert.equal(isGa4Target("malang"), false);
  assert.equal(isGa4Target("seorilabs/vernhald"), false);
  assert.equal(isGa4Target("__proto__"), false);
});

test("실행이 저장소의 키, 워크플로, 앱, main과 같은 한국 날짜에 모두 맞는다", () => {
  const key = "bloomhand-ga4-vzyx-2026-12-09";
  const run = {
    workflow_id: 1234,
    event: "workflow_dispatch",
    head_branch: "main",
    display_title: "Bloomhand GA4 aggregate [" + key + "]",
    actor: { login: "seorilabs-backoffice[bot]" },
    created_at: "2026-12-09T04:07:05Z",
  };
  assert.ok(matchesGa4Run("bloomhand", 1234, key, run));
  assert.equal(matchesGa4Run("vernhald", 1234, key, run), false);
  assert.equal(matchesGa4Run("bloomhand", 5678, key, run), false);
  assert.equal(matchesGa4Run("bloomhand", 1234, key, { ...run, event: "schedule" }), false);
  assert.equal(matchesGa4Run("bloomhand", 1234, key, { ...run, head_branch: "feature/other" }), false);
  assert.equal(matchesGa4Run("bloomhand", 1234, key, { ...run, head_branch: null }), false);
  assert.equal(matchesGa4Run("bloomhand", 1234, key, { ...run, actor: { login: "operator" } }), false);
  assert.equal(matchesGa4Run("bloomhand", 1234, key, { ...run, created_at: "2026-12-08T14:59:59Z" }), false);
});

test("한 앱의 실행 오류를 다른 앱과 격리한다", async () => {
  const result = await runGa4Dispatches(
    async (app) => {
      if (app === "bloomhand") throw Error("invalid config");
      return app + " completed";
    },
    (app) => app + " failed",
  );
  assert.deepEqual(result, {
    jomul: "jomul completed", bloomhand: "bloomhand failed", vernhald: "vernhald completed",
  });
});

test("KST 일일 슬롯은 한국 날짜와 허용 시간을 사용한다", () => {
  assert.equal(ga4Slot("jomul", daily, new Date(day.getTime() - 1), false), null);
  assert.deepEqual(ga4Slot("jomul", daily, day, false), expected);
  assert.equal(ga4Slot("jomul", daily, new Date(day.getTime() + 15 * 60_000), false), null);
});

test("비활성화, 시간 제한 파일럿과 수동 호출을 분리한다", () => {
  assert.equal(ga4Slot("jomul", {}, day, false), null);
  assert.equal(ga4Slot("jomul", daily, day, true), null);
  assert.equal(ga4Slot("jomul", { manualDate: "2026-12-08" }, day, true), null);
  assert.deepEqual(ga4Slot("jomul", { manualDate: "2026-12-09" }, day, true), {
    key: "jomul-ga4-vzyx-manual-2026-12-09",
    scheduledFor: new Date("2026-12-08T15:00:00Z"),
  });
  assert.deepEqual(ga4Slot("jomul", { pilotAt: day.toISOString() }, day, false), expected);
});

test("응답 유실과 중복 스케줄 호출은 재전송 없이 readback한다", async () => {
  let reserved = false;
  let dispatched = 0;
  let stored: Ga4Result = { status: "dispatching" };
  const ports = {
    async reserve() {
      if (reserved) return { created: false, previous: stored };
      reserved = true;
      return { created: true, previous: stored };
    },
    async dispatch() { dispatched += 1; throw Error("connection terminated"); },
    async readback() { return success; },
    async save(result: Ga4Result) { stored = result; },
  };
  assert.deepEqual(await reconcileGa4("jomul", expected, ports), { status: "readback_required" });
  assert.deepEqual(await reconcileGa4("jomul", expected, ports), success);
  assert.deepEqual(await reconcileGa4("jomul", expected, ports), success);
  assert.equal(dispatched, 1);
});

test("실행 ID가 반환되면 후속 검증이 해당 ID를 조회한다", async () => {
  let reserved = false;
  let stored: Ga4Result = { status: "dispatching" };
  const ids: Array<number | undefined> = [];
  const ports = {
    async reserve() {
      const created = !reserved;
      reserved = true;
      return { created, previous: stored };
    },
    async dispatch() { return 42; },
    async readback(runId?: number) { ids.push(runId); return success; },
    async save(result: Ga4Result) { stored = result; },
  };
  assert.deepEqual(await reconcileGa4("jomul", expected, ports), { status: "dispatched", runId: 42 });
  assert.deepEqual(await reconcileGa4("jomul", expected, ports), success);
  assert.deepEqual(ids, [42]);
});

test("같은 키의 동시 두 호출 중 한 건만 실행을 생성한다", async () => {
  const at = new Date("2026-12-09T04:17:00Z");
  const slot = ga4Slot("vernhald", daily, at, false);
  assert.ok(slot);
  const previous = { status: "dispatching" } as const;
  let reserved = false;
  let posted = 0;
  const ports = {
    async reserve() {
      const created = !reserved;
      reserved = true;
      return { created, previous };
    },
    async dispatch() {
      posted += 1;
      return 42;
    },
    async readback() { return null; },
    async save() {},
  };
  await assert.rejects(reconcileGa4("bloomhand", slot, ports), /GA4_SLOT_INVALID/u);
  await Promise.all([reconcileGa4("vernhald", slot, ports), reconcileGa4("vernhald", slot, ports)]);
  assert.equal(posted, 1);
});
