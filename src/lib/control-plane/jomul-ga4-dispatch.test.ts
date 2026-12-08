import assert from "node:assert/strict";
import test from "node:test";

import {
  jomulGa4Slot,
  reconcileJomulGa4,
  type JomulGa4Result,
} from "./jomul-ga4-dispatch";

const day = new Date("2026-12-08T16:07:00Z");
const daily = { daily: true };
const expected = {
  key: "jomul-ga4-vzyx-2026-12-09",
  scheduledFor: day,
};
const success = { status: "completed", runId: 42, artifactId: 54 } as const;

test("KST 일일 슬롯은 한국 날짜와 허용 시간을 사용한다", () => {
  assert.equal(jomulGa4Slot(daily, new Date(day.getTime() - 1), false), null);
  assert.deepEqual(jomulGa4Slot(daily, day, false), expected);
  assert.equal(jomulGa4Slot(daily, new Date(day.getTime() + 15 * 60_000), false), null);
});

test("비활성화, 시간 제한 파일럿과 수동 호출을 분리한다", () => {
  assert.equal(jomulGa4Slot({}, day, false), null);
  assert.equal(jomulGa4Slot(daily, day, true), null);
  assert.equal(jomulGa4Slot({ manualDate: "2026-12-08" }, day, true), null);
  assert.deepEqual(jomulGa4Slot({ manualDate: "2026-12-09" }, day, true), {
    key: "jomul-ga4-vzyx-manual-2026-12-09",
    scheduledFor: new Date("2026-12-08T15:00:00Z"),
  });
  assert.deepEqual(jomulGa4Slot({ pilotAt: day.toISOString() }, day, false), expected);
});

test("응답 유실과 중복 스케줄 호출은 재전송 없이 readback한다", async () => {
  let reserved = false;
  let dispatched = 0;
  let stored: JomulGa4Result = { status: "dispatching" };
  const ports = {
    async reserve() {
      if (reserved) return { created: false, previous: stored };
      reserved = true;
      return { created: true, previous: stored };
    },
    async dispatch() { dispatched += 1; throw Error("connection terminated"); },
    async readback() { return success; },
    async save(result: JomulGa4Result) { stored = result; },
  };
  assert.deepEqual(await reconcileJomulGa4(expected, ports), { status: "readback_required" });
  assert.deepEqual(await reconcileJomulGa4(expected, ports), success);
  assert.deepEqual(await reconcileJomulGa4(expected, ports), success);
  assert.equal(dispatched, 1);
});

test("실행 ID가 반환되면 후속 검증이 해당 ID를 조회한다", async () => {
  let reserved = false;
  let stored: JomulGa4Result = { status: "dispatching" };
  const ids: Array<number | undefined> = [];
  const ports = {
    async reserve() {
      const created = !reserved;
      reserved = true;
      return { created, previous: stored };
    },
    async dispatch() { return 42; },
    async readback(runId?: number) { ids.push(runId); return success; },
    async save(result: JomulGa4Result) { stored = result; },
  };
  assert.deepEqual(await reconcileJomulGa4(expected, ports), { status: "dispatched", runId: 42 });
  assert.deepEqual(await reconcileJomulGa4(expected, ports), success);
  assert.deepEqual(ids, [42]);
});
