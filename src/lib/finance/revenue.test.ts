import assert from "node:assert/strict";
import test from "node:test";
import { newRevenue, monthTotals, revenueWindow, type RevenueCell } from "./revenue";
import { renderRevenueReport, type RevenueBasis } from "./revenue-presentation";
import { renderSlackMessage } from "@/lib/slack/message";

const cell = (c: Partial<RevenueCell> = {}): RevenueCell => ({ category: "app", store: "App Store", id: c.product ?? "게임 A", product: "게임 A", day: "2026-12-23", unit: "건", units: 1, currency: "USD", amount: "2.99", net: "2.1", ...c });
const basis: RevenueBasis = { appStore: { through: "2026-12-23", failed: 0, waiting: 0, unclassified: 0 }, play: { failed: false, denied: 0, missing: 2, updatedDay: null }, kdp: { failed: false, through: "2026-12-24" } };
const report = (cells: RevenueCell[], previous: RevenueCell[] | null, day = "2026-12-25", b = basis) => renderRevenueReport({ day, cells, previous, basis: b });

test("집계 구간은 보고일 전날이 속한 달과 그 앞달이다", () => {
  assert.deepEqual(revenueWindow("2026-12-25"), { month: "2026-12", from: "2026-11-01", through: "2026-12-24" });
  assert.deepEqual(revenueWindow("2027-01-01"), { month: "2026-12", from: "2026-11-01", through: "2026-12-31" });
  assert.deepEqual(revenueWindow("2027-01-02"), { month: "2027-01", from: "2026-12-01", through: "2027-01-01" });
});

test("한 번 보고한 판매는 다시 새 판매가 되지 않고 늦게 온 판매는 한 번 나온다", () => {
  const first = [cell()];
  assert.deepEqual(newRevenue(first, first, "2026-11-01"), []);
  const late = [...first, cell({ day: "2026-12-19", amount: "5.98", net: "4.2", units: 2 })];
  assert.deepEqual(newRevenue(late, first, "2026-11-01").map((row) => [row.units, row.amount, row.net, row.firstDay, row.lastDay]), [[2, "5.98", "4.2", "2026-12-19", "2026-12-19"]]);
  assert.deepEqual(newRevenue(late, late, "2026-11-01"), []);
});

test("환불과 사라진 판매는 음수이고 같은 상품의 여러 날은 한 줄이다", () => {
  assert.deepEqual(newRevenue([], [cell()], "2026-11-01").map((row) => [row.units, row.amount]), [[-1, "-2.99"]]);
  const rows = newRevenue([cell(), cell({ day: "2026-12-21" })], [], "2026-11-01");
  assert.deepEqual(rows.map((row) => [row.units, row.amount, row.firstDay, row.lastDay]), [[2, "5.98", "2026-12-21", "2026-12-23"]]);
});

test("집계 구간을 벗어난 지난 보고 자료를 환불로 오해하지 않는다", () => {
  assert.deepEqual(newRevenue([], [cell({ day: "2026-11-30" })], "2026-12-01"), []);
});

test("이름이 바뀐 앱과 날짜만 옮겨진 판매는 새 판매가 아니다", () => {
  assert.deepEqual(newRevenue([cell({ id: "a", product: "새 이름" })], [cell({ id: "a", product: "옛 이름" })], "2026-11-01"), []);
  assert.deepEqual(newRevenue([cell({ day: "2026-12-22" })], [cell()], "2026-11-01"), []);
});

test("건수를 주지 않는 스토어가 섞이면 월 건수를 전체처럼 쓰지 않는다", () => {
  const mixed = [cell({ category: "iap" }), cell({ category: "iap", store: "다른 스토어", unit: null, units: null, currency: "KRW", amount: "3300", net: "2800" })];
  assert.deepEqual(monthTotals(mixed, "iap", "2026-12").units, []);
});

test("월 단위로만 온 로열티도 그 달에 싣는다", () => {
  const monthly = cell({ category: "book", store: "KDP", product: "그림책 B", unit: "권", day: "2026-12", net: null });
  assert.match(report([monthly], []), /12월 1권 · \$2\.99\n- 그림책 B · KDP \*\*1권 · \$2\.99\*\* · 12월/);
});

test("월 누적은 통화를 합치지 않고 다른 달을 더하지 않는다", () => {
  const totals = monthTotals([cell(), cell({ currency: "KRW", amount: "3300", store: "Google Play" }), cell({ day: "2026-11-30" })], "app", "2026-12");
  assert.deepEqual(totals, { units: [{ unit: "건", value: 2 }], amounts: [{ currency: "KRW", value: "3300" }, { currency: "USD", value: "2.99" }] });
});

test("앱 판매, 책, 인앱결제, 광고를 나누고 새로 확인된 것만 목록에 싣는다", () => {
  const seen = cell({ product: "게임 B", amount: "8.97", net: "6.3", units: 3 });
  const text = report([seen, cell(),
    cell({ category: "book", store: "KDP", product: "그림책 B", unit: "권", amount: "1.79", net: null, day: "2026-12-24" }),
    cell({ category: "book", store: "KDP", product: "그림책 B", unit: "쪽", units: 120, amount: null, net: null, currency: null, day: "2026-12-24" }),
    cell({ category: "iap", store: "Google Play", product: "게임 C", currency: "KRW", amount: "3300", net: null, day: "2026-12-20" }),
    cell({ category: "ad", store: "AdMob", product: "게임 C", unit: null, units: null, currency: "KRW", amount: "1234.4", net: null, day: "2026-12-24" }),
  ], [seen]);
  const lines = text.split("\n");
  assert.equal(lines[0], "**💰 수익 보고 · 2026-12-25**");
  assert.ok(lines.includes("**📱 앱 판매** · 12월 4건 · $11.96"));
  assert.ok(lines.includes("- 게임 A · App Store **1건 · $2.99** (수수료 뒤 $2.10) · 12-23"));
  assert.doesNotMatch(text, /게임 B/);
  assert.ok(lines.includes("**📚 책 판매** · 12월 1권 · 120쪽 · $1.79"));
  assert.ok(lines.includes("- 그림책 B · KDP **1권 · $1.79** · 12-24"));
  assert.ok(lines.includes("- 그림책 B · KDP **120쪽** · 12-24"));
  assert.ok(lines.includes("- 게임 C · Google Play **1건 · 3,300원** · 12-20"));
  assert.ok(lines.includes("**📺 광고** · 12월 1,234원"));
  assert.ok(text.indexOf("앱 판매") < text.indexOf("책 판매") && text.indexOf("책 판매") < text.indexOf("인앱결제") && text.indexOf("인앱결제") < text.indexOf("광고"));
  assert.doesNotMatch(text, /GitHub|GCP|LLM/);
  assert.equal(renderSlackMessage(text).blocks[0].type, "header");
});

test("새 판매가 없는 날과 첫 보고, 환불을 구분해 적는다", () => {
  const quiet = report([cell()], [cell()]);
  assert.match(quiet, /\*\*📱 앱 판매\*\* · 12월 1건 · \$2\.99\n- 새로 확인된 판매 없음/);
  assert.match(quiet, /\*\*📚 책 판매\*\* · 12월 확인된 판매 없음\n\n/);
  const first = report([cell(), cell({ product: "게임 B", day: "2026-11-30" })], null);
  assert.match(first, /첫 보고라 이번 달 전체를 싣습니다/);
  assert.match(first, /- 게임 A · App Store \*\*1건/);
  assert.doesNotMatch(first, /게임 B/, "지난달 판매를 새 판매로 싣지 않는다");
  assert.doesNotMatch(quiet, /첫 보고/);
  assert.match(report([], [cell()]), /- 환불·정정 게임 A · App Store \*\*-1건 · -\$2\.99\*\*/);
});

test("자료가 없거나 수집에 실패한 스토어를 0으로 숨기지 않는다", () => {
  const ok = report([], []);
  assert.match(ok, /- Google Play 12월 판매 파일 없음 · 판매 뒤 3~7일에 반영/);
  const broken = report([], [], "2026-12-25", { appStore: { through: null, failed: 0, waiting: 0, unclassified: 0 }, play: { failed: true, denied: 0, missing: 0, updatedDay: "2026-12-20" }, kdp: { failed: true, through: null } });
  assert.match(broken, /- ⚠️ App Store 미수집/);
  const partial = report([], [], "2026-12-25", { ...basis, appStore: { through: "2026-12-22", failed: 2, waiting: 1, unclassified: 0 }, play: { failed: false, denied: 0, missing: 0, updatedDay: "2026-12-20" } });
  assert.match(partial, /- ⚠️ App Store 12-22까지 · 2개 앱 수집 실패 · 1개 앱 자료 대기/);
  assert.match(report([], [], "2026-12-25", { ...basis, appStore: { ...basis.appStore, unclassified: 2 } }), /- ⚠️ App Store 12-23까지 · 종류를 모르는 구매 2건 제외/);
  assert.match(partial, /- Google Play 12월 파일 12-20 갱신 · 판매 뒤 3~7일에 반영/);
  assert.match(broken, /- ⚠️ Google Play 최근 수집 실패 · 12-20 파일 기준/);
  assert.match(broken, /- ⚠️ KDP 최근 수집 실패 · 확인된 자료 없음/);
});

test("볼 수 없는 Google Play 계정과 파일이 없는 계정을 다른 계정의 자료로 가리지 않는다", () => {
  const play = (value: RevenueBasis["play"]) => report([], [], "2026-12-25", { ...basis, play: value });
  const denied = play({ failed: false, denied: 1, missing: 0, updatedDay: "2026-12-20" });
  assert.match(denied, /- ⚠️ Google Play 계정 1개는 판매 자료를 볼 권한 없음 · Play Console의 재무 데이터 보기 권한 확인 필요/);
  assert.match(denied, /- Google Play 12월 파일 12-20 갱신 · 판매 뒤 3~7일에 반영/);
  assert.doesNotMatch(denied, /최근 수집 실패/);
  assert.match(play({ failed: false, denied: 0, missing: 1, updatedDay: "2026-12-20" }), /- Google Play 12월 파일 12-20 갱신 · 계정 1개는 파일 없음 · 판매 뒤 3~7일에 반영/);
  assert.match(play({ failed: false, denied: 1, missing: 1, updatedDay: null }), /- Google Play 나머지 계정 1개는 12월 판매 파일 없음 · 판매 뒤 3~7일에 반영/);
  assert.match(play({ failed: true, denied: 0, missing: 1, updatedDay: null }), /- ⚠️ Google Play 최근 수집 실패 · 확인된 자료 없음 · 계정 1개는 파일 없음/);
  // 모든 계정을 볼 수 없으면 "파일 없음"이라고 쓰지 않는다.
  assert.doesNotMatch(play({ failed: false, denied: 2, missing: 0, updatedDay: null }), /판매 파일 없음/);
});

test("상품이 많으면 큰 금액부터 싣고 나머지를 합친다", () => {
  const cells = Array.from({ length: 12 }, (_, i) => cell({ category: "ad", store: "AdMob", product: `앱${i}`, unit: null, units: null, currency: "KRW", amount: String((i + 1) * 100), net: null }));
  const text = report(cells, []);
  assert.match(text, /- 앱11 · AdMob \*\*1,200원\*\*/);
  assert.match(text, /- 외 7개 · 2,800원/);
});

test("상품 이름을 서식이나 멘션으로 해석하지 않는다", () => {
  assert.doesNotMatch(report([cell({ product: "<!channel> *굵게*" })], []), /<!channel>|[^\\]\*굵게/);
});
