import assert from "node:assert/strict";
import test from "node:test";
import { datasetAbsenceExpected, eventsAfterExportLink, exportDaysToVerify, isMissingDataset, missingExportDays } from "@/lib/analytics/ga4-landing";
import { parseEventCounts } from "@/lib/ga4/event-counts";

const end = "2026-12-15";

test("정상 지연과 이미 알린 오래된 날은 이벤트 유무를 묻지 않는다", () => {
  const notLanded = ["2026-11-16", "2026-12-05", "2026-12-06", "2026-12-12", "2026-12-13", "2026-12-15"];
  assert.deepEqual(exportDaysToVerify(end, notLanded), ["2026-12-06", "2026-12-12"]);
  assert.deepEqual(exportDaysToVerify(end, ["2026-12-14"]), []);
});

test("이벤트가 없던 날의 테이블 부재는 누락이 아니다", () => {
  const days = ["2026-12-10", "2026-12-11", "2026-12-12"];
  assert.deepEqual(missingExportDays(days, new Map([["2026-12-10", 0], ["2026-12-11", 47]])), ["2026-12-11"]);
  assert.deepEqual(missingExportDays(days, new Map()), []);
});

test("내보내기를 켠 날까지의 이벤트는 누락으로 보지 않고, 연결이 없으면 거르지 않는다", () => {
  const events = new Map([["2026-12-07", 25], ["2026-12-11", 2], ["2026-12-12", 4]]);
  assert.deepEqual([...eventsAfterExportLink(events, "2026-12-11")], [["2026-12-12", 4]]);
  assert.deepEqual(eventsAfterExportLink(events, null), events);
});

test("데이터셋 부재는 이벤트가 없거나 최근 3일 안에만 있을 때 정상이다", () => {
  assert.equal(datasetAbsenceExpected(end, new Map()), true);
  assert.equal(datasetAbsenceExpected(end, new Map([["2026-12-13", 5], ["2026-12-01", 0]])), true);
  assert.equal(datasetAbsenceExpected(end, new Map([["2026-12-12", 1]])), false);
});

test("데이터셋 부재만 구분하고 권한·테이블 오류는 실패로 남긴다", () => {
  assert.equal(isMissingDataset(new Error("Not found: Dataset qa:analytics_1 was not found in location US")), true);
  for (const message of ["Not found: Table qa:analytics_1.events_20261201", "Access Denied: Dataset qa:analytics_1", "Not found: Project qa", "socket hang up"]) {
    assert.equal(isMissingDataset(new Error(message)), false, message);
  }
  assert.equal(isMissingDataset("Not found: Dataset"), false);
});

test("일별 이벤트 응답은 달력일로 바꾸고 알 수 없는 형식은 0으로 읽지 않는다", () => {
  const row = (date: string, count: string) => ({ dimensionValues: [{ value: date }], metricValues: [{ value: count }] });
  assert.deepEqual([...parseEventCounts({ rows: [row("20261116", "47"), row("20261117", "3")] })], [["2026-11-16", 47], ["2026-11-17", 3]]);
  assert.equal(parseEventCounts({ rows: [] }).size, 0);
  assert.equal(parseEventCounts({}).size, 0);
  assert.throws(() => parseEventCounts({ rows: [row("(other)", "3")] }));
  assert.throws(() => parseEventCounts({ rows: [row("20261116", "알 수 없음")] }));
});
