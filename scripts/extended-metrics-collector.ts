import { prisma } from "@/lib/prisma";
import { collectExtendedMetrics } from "@/lib/analytics/extended-collect";
import { checkStoreReportConnections } from "@/lib/core/metric-connection-check";
import { collectPlaySales } from "@/lib/finance/play-sales";

async function main() {
  // Play 판매는 몇 초면 끝난다. 오래 걸리는 앱별 수집이 9시를 넘겨도 수익 보고에 들어가도록 먼저 읽는다.
  const playSales = await collectPlaySales();
  console.log(JSON.stringify({ playSales }));
  const extended = await collectExtendedMetrics();
  console.log(JSON.stringify(extended));
  const now = new Date();
  console.log(JSON.stringify({ storeReportConnections: await checkStoreReportConnections(now, `extended-metrics:${now.toISOString()}`) }));
  if ([...playSales, ...extended.results].some((row) => row.status === "failed")) process.exitCode = 1;
}
main().catch(() => { console.error("공급자 지표 수집에 실패했습니다. 수집 원장을 확인하세요."); process.exitCode = 1; }).finally(() => prisma.$disconnect());
