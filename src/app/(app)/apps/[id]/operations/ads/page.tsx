import { notFound } from "next/navigation";

import { ToolCatalog, WorkspaceSection } from "@/components/app-ops/WorkspaceUi";
import { toolsForSection } from "@/lib/app-ops/manifest";
import { visibleAppWhere } from "@/lib/domain/app-visibility";
import { dbDay } from "@/lib/analytics/metric-day";
import { AIT_METRICS_ENDED_LABEL, primaryListingForSlug } from "@/lib/analytics/ait-apps";
import { prisma } from "@/lib/prisma";

export default async function AppAdsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const app = await prisma.app.findFirst({
    where: { id, ...visibleAppWhere },
    select: {
      id: true,
      slug: true,
      repoFullName: true,
      opsManifest: true,
    },
  });
  if (!app) notFound();
  const aitListing = primaryListingForSlug(app.slug);
  const [ga4, consoleMetric] = await Promise.all([
    prisma.appMetricDaily.findFirst({
      where: { appId: app.id },
      orderBy: { date: "desc" },
      select: {
        date: true,
        adCtaUsers: true,
        adCtaImpressions: true,
        adCompletedUsers: true,
        adCompletions: true,
        networkAdUsers: true,
        networkAdImpressions: true,
      },
    }),
    prisma.appConsoleMetricDaily.findFirst({
      // 콘솔 리스팅이 여럿인 App(예: crossword-puzzle)은 primary 리스팅만.
      where: { appId: app.id, miniAppId: aitListing?.miniAppId },
      orderBy: { date: "desc" },
      select: {
        date: true,
        iaaImpressions: true,
        iaaEarningKrw: true,
      },
    }),
  ]);
  const tools = toolsForSection(app.opsManifest, "ads");

  return (
    <div className="space-y-8">
      <WorkspaceSection
        title="광고 현황"
        description="CTA 노출, 보상 완료, 실제 네트워크 노출과 채널별 수익 상태를 분리해 확인합니다."
      >
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <AdCard label="GA4 CTA 노출 사용자" value={ga4?.adCtaUsers} date={ga4?.date} />
          <AdCard label="GA4 CTA 노출" value={ga4?.adCtaImpressions} date={ga4?.date} />
          <AdCard label="GA4 광고 완료 사용자" value={ga4?.adCompletedUsers} date={ga4?.date} />
          <AdCard label="GA4 광고 완료" value={ga4?.adCompletions} date={ga4?.date} />
          <AdCard label="GA4 실제 노출 사용자" value={ga4?.networkAdUsers} date={ga4?.date} />
          <AdCard label="GA4 실제 광고 노출" value={ga4?.networkAdImpressions} date={ga4?.date} />
          {(aitListing || consoleMetric) && <><AdCard
            label={`앱인토스 광고 노출 · ${AIT_METRICS_ENDED_LABEL}`}
            value={consoleMetric?.iaaImpressions}
            date={consoleMetric?.date}
          />
          <AdCard
            label={`앱인토스 광고 수익 · ${AIT_METRICS_ENDED_LABEL}`}
            value={
              consoleMetric?.iaaEarningKrw != null
                ? `₩${Math.round(consoleMetric.iaaEarningKrw).toLocaleString("ko-KR")}`
                : undefined
            }
            date={consoleMetric?.date}
          /></>}
        </div>
      </WorkspaceSection>

      <WorkspaceSection
        title="광고 오퍼레이션"
        description="placement 상태, 빈도 제한, 테스트 모드와 광고 보상 검증을 게임별로 선언합니다."
      >
        <ToolCatalog
          appId={app.id}
          tools={tools}
          repoFullName={app.repoFullName}
          emptyTitle="광고 오퍼레이션이 아직 없습니다"
          emptyDescription="광고 위치·빈도 제한·테스트 광고 검증 도구가 연결되면 표시됩니다."
        />
      </WorkspaceSection>
    </div>
  );
}

function AdCard({
  label,
  value,
  date,
}: {
  label: string;
  value?: string | number | null;
  date?: Date | null;
}) {
  return (
    <div className="rounded-lg border border-neutral-200 bg-white p-4">
      <div className="text-xs text-neutral-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold text-neutral-900">{value ?? "—"}</div>
      <div className="mt-1 text-[11px] text-neutral-400">
        {date ? `기준일 ${dbDay(date)}` : "데이터 없음"}
      </div>
    </div>
  );
}
