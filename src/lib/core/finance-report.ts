import { prisma } from "@/lib/prisma";
import { metricDayOf } from "@/lib/analytics/metric-day";
import { collectFinanceCosts, financeMonth, type FinanceCollectResult } from "@/lib/core/finance-costs";
import { enqueueDailyReport, sendRevenueReport } from "@/lib/finance/revenue-report";
import { beginCollection, completeCollection } from "@/lib/insights/collection";
import { bold, count, money } from "@/lib/report/digest-format";

/**
 * 인프라 비용 보고. 미설정은 숨기지 않고 한 줄로 모으고 조회 실패는 경고로 드러낸다.
 * 예산과 분량 경고는 근거와 함께 매일 싣는다.
 */
export function renderCostReport(costs: FinanceCollectResult & { month: string }): string {
  const { figures } = costs, rows: string[] = [], unset: string[] = [], failed: string[] = [], unknown: string[] = [];
  const usd = money("USD");
  const absent = (name: string) => {
    const line = costs.summaryLines.find((item) => item.startsWith(`- ${name}`)) ?? "";
    (line.includes("미설정") ? unset : line.includes("조회 실패") ? failed : unknown).push(name);
  };
  if (figures.github) {
    const { quotaMinutes, includedMinutes, netUsd } = figures.github;
    const usage = includedMinutes > 0 ? `${bold(`${Math.round((quotaMinutes / includedMinutes) * 100)}%`)} · ${count("")(quotaMinutes)}/${count("분")(includedMinutes)}` : bold(count("분")(quotaMinutes));
    rows.push(`- GitHub Actions ${usage} · 실청구 ${usd(netUsd)}`);
  } else absent("GitHub");
  if (figures.gcp) rows.push(`- GCP ${bold(money(figures.gcp.currency)(figures.gcp.total))}`); else absent("GCP");
  if (figures.llm) rows.push(`- LLM ${bold(usd(figures.llm.totalUsd))}`); else absent("LLM");
  if (figures.stability) rows.push(`- Stability 잔여 ${bold(`${count("")(Math.round(figures.stability.credits))} 크레딧`)}`); else absent("Stability");
  if (unset.length) rows.push(`- 미설정 · ${unset.join(", ")}`);
  if (failed.length) rows.push(`- ⚠️ 조회 실패 · ${failed.join(", ")}`);
  if (unknown.length) rows.push(`- ⚠️ 미수집 · ${unknown.join(", ")}`);
  const warnings = costs.warnings.length ? ["", bold(`⚠️ 비용 경고 ${costs.warnings.length}건`), ...costs.warnings.map((item) => `- ${[bold(item.title), ...item.evidence].join(" · ")}`)] : [];
  return [bold(`🧾 인프라 비용 · ${costs.month}`), "", ...rows, ...warnings].join("\n");
}

async function sendCostReport(now: Date) {
  const { month } = financeMonth(now), day = metricDayOf(now), dedupeKey = `infra-cost:${day}`;
  const run = await beginCollection("finance-costs", month);
  const snapshot = await collectFinanceCosts(now), figures = Object.values(snapshot.figures);
  // 11시 종합 보고서가 이 수집 결과를 읽는다.
  await completeCollection(run.id, { status: figures.every((value) => value !== null) ? "observed" : figures.some((value) => value !== null) ? "partial" : "needs_input", dataThrough: now, coverage: JSON.parse(JSON.stringify({ month, ...snapshot, collectedAt: now.toISOString() })) });
  await prisma.$transaction((db) => enqueueDailyReport({ dedupeKey, text: renderCostReport({ month, ...snapshot }), reason: "DAILY_COST_REPORT", now }, db));
  return { dedupeKey, warnings: snapshot.warnings.length };
}

const reports = { revenue: sendRevenueReport, cost: sendCostReport };
/** 수익을 먼저, 비용을 다음에 보낸다. 한쪽이 실패해도 다른 쪽은 보내고 실패는 작업 실패로 남긴다. */
export async function sendFinanceReport(now = new Date(), senders = reports) {
  const revenue = await senders.revenue(now).then((value) => ({ value }), (error: unknown) => ({ error }));
  const cost = await senders.cost(now);
  if ("error" in revenue) throw revenue.error;
  return { revenue: revenue.value, cost };
}
