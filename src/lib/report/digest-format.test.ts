import assert from "node:assert/strict";
import test from "node:test";
import { changeMark, money, shortDay, won } from "./digest-format";

test("전일 대비는 비교값이 있을 때만 방향 이모지와 변화율을 붙인다", () => {
  assert.equal(changeMark(110, 100, won), " 📈 +10%");
  assert.equal(changeMark(92.6, 100, won), " 📉 -7.4%");
  assert.equal(changeMark(100, 100, won), " ➖ 0%");
  assert.equal(changeMark(5000, 0, won), " 📈 전일 0원");
  assert.equal(changeMark(0, 0, won), " ➖");
  assert.equal(changeMark(100, null, won), "");
  assert.equal(changeMark(null, 100, won), "");
});

test("금액은 통화마다 익숙한 자릿수로 쓰고 환산하지 않는다", () => {
  assert.equal(money("KRW")(3300.4), "3,300원");
  assert.equal(money("USD")(2.1), "$2.10");
  assert.equal(money("USD")(0), "$0");
  assert.equal(money("USD")(-1234.5), "-$1,234.50");
  assert.equal(money("JPY")(300), "300 JPY");
});

test("같은 해 날짜만 월-일로 줄인다", () => {
  assert.equal(shortDay("2026-12-19", "2026-12-20"), "12-19");
  assert.equal(shortDay("2025-12-31", "2026-01-01"), "2025-12-31");
});
