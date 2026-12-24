import assert from "node:assert/strict";
import test from "node:test";
import { sumConsoleValues } from "./console-values";

test("미확인 값의 합계는 0과 구별한다", () => {
  assert.equal(sumConsoleValues([null, undefined]), null);
  assert.equal(sumConsoleValues([null, 0]), null);
  assert.equal(sumConsoleValues([null, 3, 7]), null);
  assert.equal(sumConsoleValues([0, 3, 7]), 10);
});
