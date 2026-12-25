import assert from "node:assert/strict";
import test from "node:test";
import { strToU8, zipSync } from "fflate";
import { collectPlaySales, isMissingSalesFile, parsePlaySalesArchive, type PlaySalesPorts } from "./play-sales";

const header = "Order Number,Order Charged Date,Order Charged Timestamp,Financial Status,Device Model,Product Title,Package ID,Product Type,SKU ID,Currency of Sale,Item Price,Taxes Collected,Charged Amount,City of Buyer,State of Buyer,Postal Code of Buyer,Country of Buyer,Sales Channel";
interface Order { status?: string; type?: string; sku?: string; currency?: string; amount?: string; day?: string; pkg?: string; title?: string }
const order = (o: Order = {}) => ["GPA.0000-0000-0000-00001", o.day ?? "2026-12-03", "1796256000", o.status ?? "Charged", "device-x", `"${o.title ?? "게임 A, 정식판"}"`, o.pkg ?? "com.example.gamea",
  o.type ?? "Paid app", o.sku ?? "com.example.gamea", o.currency ?? "USD", `"${o.amount ?? "2.99"}"`, "0.00", `"${o.amount ?? "2.99"}"`, "비밀도시", "비밀주", "99999", "US", "Play store"].join(",");
const archive = (rows: string[], head = header) => Buffer.from(zipSync({ "salesreport_202612.csv": strToU8([head, ...rows].join("\n") + "\n") }));

test("유료 앱과 인앱결제를 나누고 같은 날 같은 상품을 합친다", () => {
  const rows = parsePlaySalesArchive(archive([
    order(), order(),
    order({ type: "One-time product", sku: "coin", currency: "KRW", amount: "3,300.00" }),
    order({ type: "Subscription", sku: "monthly", amount: "1.10" }),
  ]));
  assert.deepEqual(rows.map((row) => [row.kind, row.sku, row.currency, row.units, row.amount]), [
    ["app", "com.example.gamea", "USD", 2, "5.98"],
    ["iap", "coin", "KRW", 1, "3300"],
    ["iap", "monthly", "USD", 1, "1.1"],
  ]);
  assert.equal(rows[0].title, "게임 A, 정식판");
});

test("환불은 금액을 빼고 부분 환불은 건수를 줄이지 않는다", () => {
  const rows = parsePlaySalesArchive(archive([order(), order({ status: "Refund" }), order({ day: "2026-12-04", status: "Partial refund", amount: "-1.00" })]));
  assert.deepEqual(rows.map((row) => [row.day, row.units, row.amount]), [["2026-12-03", 0, "0"], ["2026-12-04", 0, "-1"]]);
});

test("주문번호와 구매자의 상세 위치를 남기지 않는다", () => {
  const stored = JSON.stringify(parsePlaySalesArchive(archive([order()])));
  assert.doesNotMatch(stored, /GPA|비밀|99999|device-x/);
});

test("처음 보는 상태와 상품 종류, 빠진 열은 추정하지 않고 실패한다", () => {
  assert.throws(() => parsePlaySalesArchive(archive([order({ status: "Chargeback" })])), /PLAY_SALES_STATUS_UNKNOWN/);
  assert.throws(() => parsePlaySalesArchive(archive([order({ type: "Bundle" })])), /PLAY_SALES_PRODUCT_TYPE_UNKNOWN/);
  assert.throws(() => parsePlaySalesArchive(archive([order({ amount: "무료" })])), /PLAY_SALES_AMOUNT_INVALID/);
  assert.throws(() => parsePlaySalesArchive(archive([], header.replace("Charged Amount", "Total"))), /PLAY_SALES_FIELD_MISSING/);
  assert.throws(() => parsePlaySalesArchive(Buffer.from("not a zip")), /PLAY_SALES_ARCHIVE_INVALID/);
});

function ports(files: Record<string, Buffer | Error>) {
  const saved: Array<Parameters<PlaySalesPorts["save"]>[0]> = [], read: string[] = [];
  const value: PlaySalesPorts = {
    async read(account, month) {
      read.push(`${account}:${month}`);
      const file = files[`${account}:${month}`];
      if (file instanceof Error) throw file;
      return file ? { bytes: file, generation: "1", updatedAt: "2026-12-07T00:00:00.000Z" } : null;
    },
    async save(run) { saved.push(run); },
  };
  return { value, saved, read };
}
const now = new Date("2026-12-24T23:00:00Z"); // 한국 시간 12월 25일 08:00

test("이번 달과 지난달을 읽고 파일이 없는 계정을 0건으로 만들지 않는다", async () => {
  const p = ports({ "1:2026-12": archive([order()]) });
  const result = await collectPlaySales(now, ["1", "2"], p.value);
  assert.deepEqual(p.read, ["1:2026-11", "1:2026-12", "2:2026-11", "2:2026-12"]);
  assert.deepEqual(result, [{ account: "1", status: "observed", rows: 1, errorCode: null }, { account: "2", status: "not_landed", rows: 0, errorCode: null }]);
  assert.equal(p.saved[0].coverage?.sales.length, 1);
  assert.deepEqual(p.saved[1].coverage?.files, [{ month: "2026-11", generation: null, updatedAt: null }, { month: "2026-12", generation: null, updatedAt: null }]);
});

test("한 계정의 실패는 다른 계정을 막지 않고 반쪽 자료를 저장하지 않는다", async () => {
  const p = ports({ "1:2026-11": archive([order()]), "1:2026-12": Object.assign(new Error("denied"), { code: 403 }), "2:2026-12": archive([order({ type: "Bundle" })]), "3:2026-12": archive([order()]) });
  const result = await collectPlaySales(now, ["1", "2", "3"], p.value);
  assert.deepEqual(result.map((row) => [row.status, row.errorCode]), [["needs_input", "PLAY_SALES_PERMISSION_REQUIRED"], ["failed", "PLAY_SALES_PRODUCT_TYPE_UNKNOWN"], ["observed", null]]);
  assert.equal(p.saved[0].coverage, undefined);
});

test("저장소가 없거나 볼 수 없는 것을 판매 파일이 없는 것으로 보지 않는다", () => {
  const error = (code: number, message: string) => Object.assign(new Error(message), { code });
  assert.equal(isMissingSalesFile(error(404, "No such object: pubsite_prod_1/sales/salesreport_202612.zip")), true);
  assert.equal(isMissingSalesFile(error(404, "The specified bucket does not exist.")), false);
  assert.equal(isMissingSalesFile(error(404, "Not Found")), false, "모르는 응답은 파일 없음으로 추정하지 않는다");
  assert.equal(isMissingSalesFile(error(403, "does not have storage.objects.get access")), false);
});
