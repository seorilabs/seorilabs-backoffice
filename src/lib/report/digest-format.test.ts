import assert from "node:assert/strict";
import test from "node:test";
import { changeMark, figure, shortDay, won } from "./digest-format";

test("전일 대비는 비교값이 있을 때만 방향 이모지와 변화율을 붙인다", () => {
  assert.equal(changeMark(110, 100, won), " 📈 +10%");
  assert.equal(changeMark(92.6, 100, won), " 📉 -7.4%");
  assert.equal(changeMark(100, 100, won), " ➖ 0%");
  assert.equal(changeMark(5000, 0, won), " 📈 전일 0원");
  assert.equal(changeMark(0, 0, won), " ➖");
  assert.equal(changeMark(100, null, won), "");
  assert.equal(changeMark(null, 100, won), "");
});

test("굵은 글씨는 실제 값에만 쓰고 미수집은 평문이다", () => {
  assert.equal(figure(48250, won), "**48,250원**");
  assert.equal(figure(0, won), "**0원**");
  assert.equal(figure(null, won), "미수집");
});

test("같은 해 날짜만 월-일로 줄인다", () => {
  assert.equal(shortDay("2026-12-19", "2026-12-20"), "12-19");
  assert.equal(shortDay("2025-12-31", "2026-01-01"), "2025-12-31");
});
