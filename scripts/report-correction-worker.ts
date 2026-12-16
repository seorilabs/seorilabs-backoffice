import { prisma } from "@/lib/prisma";
import { correctRecentDailyReports } from "@/lib/report/daily-publication";

// 최근 8일 정정은 웹 메모리 한도를 넘길 수 있어 전용 작업에서 하루씩 처리한다.
correctRecentDailyReports().then((result) => {
  console.log(JSON.stringify(result));
}).catch((error) => {
  console.error("[report-correction] 정정 실패:", error);
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
