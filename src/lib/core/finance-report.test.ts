import assert from "node:assert/strict";
import test from "node:test";
import { renderCostReport, sendFinanceReport } from "@/lib/core/finance-report";
import type { FinanceCollectResult } from "@/lib/core/finance-costs";
import { renderSlackMessage } from "@/lib/slack/message";

const costs = (overrides: Partial<FinanceCollectResult> = {}) => ({
  month: "2026-12", warnings: [],
  summaryLines: ["이번 달(2026-12) 종량제 현황", "- GCP: 조회 실패 (Access Denied)", "- Stability: 미설정 (STABILITY_API_KEY 없음)"],
  figures: { github: { quotaMinutes: 1171, includedMinutes: 3000, grossUsd: 7, netUsd: 0 }, gcp: null, llm: { totalUsd: 2.4 }, stability: null },
  ...overrides,
});

test("인프라 비용은 확인한 값, 미설정, 조회 실패를 구분하고 수익을 싣지 않는다", () => {
  const text = renderCostReport(costs());
  assert.equal(text, ["**🧾 인프라 비용 · 2026-12**", "",
    "- GitHub Actions **39%** · 1,171/3,000분 · 실청구 $0", "- LLM **$2.40**", "- 미설정 · Stability", "- ⚠️ 조회 실패 · GCP"].join("\n"));
  assert.doesNotMatch(text, /Access Denied|수익|판매/);
  assert.equal(renderSlackMessage(text).blocks[0].type, "header");
});

test("비용 경고는 매일 근거와 함께 싣는다", () => {
  const text = renderCostReport(costs({
    figures: { github: null, gcp: { total: 22_000, currency: "KRW" }, llm: null, stability: { credits: 80.4 } },
    warnings: [{ key: "gcp-budget-over:202612", title: "GCP 월 예산 초과 (110%)", detail: "설명", evidence: ["이번 달 순비용 ₩22,000 / 예산 ₩20,000"] }],
  }));
  assert.match(text, /- GCP \*\*22,000원\*\*/);
  assert.match(text, /- Stability 잔여 \*\*80 크레딧\*\*/);
  assert.match(text, /- ⚠️ 미수집 · GitHub, LLM/);
  assert.match(text, /\*\*⚠️ 비용 경고 1건\*\*\n- \*\*GCP 월 예산 초과 \(110%\)\*\* · 이번 달 순비용 ₩22,000 \/ 예산 ₩20,000$/);
});

test("수익 보고를 먼저 보내고, 실패해도 비용 보고를 보낸 뒤 실패로 끝낸다", async () => {
  const order: string[] = [], now = new Date("2026-12-25T00:00:00Z");
  const cost = async () => { order.push("cost"); return { dedupeKey: "infra-cost:2026-12-25", warnings: 0 }; };
  const revenue = async () => { order.push("revenue"); return { day: "2026-12-25", dedupeKey: "revenue-report:2026-12-25", eventId: "e", cells: 0 }; };
  const sent = await sendFinanceReport(now, { revenue, cost });
  assert.deepEqual(order, ["revenue", "cost"]);
  assert.equal(sent.revenue.dedupeKey, "revenue-report:2026-12-25");
  order.length = 0;
  await assert.rejects(sendFinanceReport(now, { cost, revenue: async () => { throw new Error("REVENUE_APPLE_PURCHASE_TYPE_UNKNOWN"); } }), /PURCHASE_TYPE_UNKNOWN/);
  assert.deepEqual(order, ["cost"]);
});
