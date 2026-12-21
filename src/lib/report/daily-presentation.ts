import { METRIC_DICTIONARY } from "@/lib/analytics/unified-metrics";
import { createHash } from "node:crypto";
import { METRIC_SPECS } from "@/lib/core/metric-highlights";
import type { OrgReportDocument } from "@/lib/core/org-report-schema";
import { sourceStateLabel } from "@/lib/insights/collection";
import { shiftMetricDay } from "@/lib/analytics/metric-day";
import { TREND, bold, changeMark, count, figure, plainName, shortDay, won } from "./digest-format";

function canonicalFact(_key: string, value: unknown): unknown {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  }
  return value;
}

function sameFact(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number") {
    if (Number.isInteger(a) && Number.isInteger(b)) return false;
    return Number.isFinite(a) && Number.isFinite(b)
      && Math.abs(a - b) <= 8 * Number.EPSILON * Math.max(1, Math.abs(a), Math.abs(b));
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => sameFact(value, b[index]));
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
    const keys = Object.keys(left).filter((key) => left[key] !== undefined);
    return keys.length === Object.keys(right).filter((key) => right[key] !== undefined).length
      && keys.every((key) => Object.hasOwn(right, key) && sameFact(left[key], right[key]));
  }
  return false;
}

export function reportConclusions(doc: OrgReportDocument): string[] {
  const conclusions = [...doc.movements]
    .filter((row) => (row.verdict === "lowlight" || row.verdict === "highlight") && !["console_iaa","console_iap"].includes(row.metricKey))
    .sort((a, b) => b.score - a.score)
    .slice(0, 3).map((row) => {
      const metric = METRIC_SPECS.find((spec) => spec.key === row.metricKey);
      return `${row.label} · ${metric?.ko ?? row.metricKey}: ${metric?.format(row.latest) ?? row.latest} (기준 ${row.baseline === null ? "없음" : metric?.format(row.baseline) ?? row.baseline})`;
    });
  if(!doc.summary.ga4.apps && !doc.apps.some(app=>app.listings.some(l=>l.dau!==null)))return ["판단할 자료가 부족합니다. 기준일 지표를 확인하지 못했습니다."];
  return conclusions.length ? conclusions : ["확보된 자료에서 기준선을 넘는 변화가 없습니다. 미수집 자료는 판단에서 제외했습니다."];
}

/** 해설·실행 시각·run ID가 달라졌다는 이유로 숫자가 같은 보고서를 정정하지 않는다. */
function reportFacts(doc: OrgReportDocument) {
  return {
    refDate: doc.refDate, summary: doc.summary, apps: doc.apps, movements: doc.movements,
    retention: doc.retention, trend: doc.edition?.trend,
    referrers: [...doc.referrers].sort((a, b) => a.dimension < b.dimension ? -1 : a.dimension > b.dimension ? 1 : 0),
    cohorts: doc.edition?.cohorts,
    costs: doc.costs ? { month: doc.costs.month, figures: doc.costs.figures, summaryLines: doc.costs.summaryLines, warnings: doc.costs.warnings } : null,
    providerMetrics: doc.edition?.providerMetrics.map((series) => ({ ...series, points: series.points.map((point) => ({ ...point, runId: undefined, sourceHash: undefined, sourceUri: undefined, configRevisionId: undefined })) })),
    sources: doc.edition?.sources.map(({ slug, source, reportType, account, state, dataThrough }) => ({ slug, source, reportType, account, state, dataThrough: dataThrough && dataThrough > doc.refDate ? doc.refDate : dataThrough })),
    actions: doc.edition?.actions,
    context: doc.edition?.context,
  };
}

export function reportFactsHash(doc: OrgReportDocument): string {
  return createHash("sha256").update(JSON.stringify(reportFacts(doc), canonicalFact)).digest("hex");
}

/** 저장된 지문은 보존하고, 정정 판단은 DB JSON 왕복 오차를 구분해 현재 사실끼리 비교한다. */
export function sameReportFacts(before: OrgReportDocument, after: OrgReportDocument): boolean {
  return sameFact(reportFacts(before), reportFacts(after));
}

export function reportCorrectionDiff(before: OrgReportDocument, after: OrgReportDocument) {
  const changes: Array<{ label: string; before: string; after: string }> = [];
  const compare = (label: string, a: string | number | null, b: string | number | null) => {
    if (!sameFact(a, b)) changes.push({ label, before: a === null ? "미수집" : String(a), after: b === null ? "미수집" : String(b) });
  };
  compare("GA4 활성 합계(명)", before.summary.ga4.apps ? before.summary.ga4.dau : null, after.summary.ga4.apps ? after.summary.ga4.dau : null);
  compare("GA4 관측 앱", before.summary.ga4.apps, after.summary.ga4.apps);
  compare("토스 광고 추정 수익(KRW)", before.summary.console.iaaKrw, after.summary.console.iaaKrw);
  compare("토스 결제 거래액(KRW)", before.summary.console.iapTrxKrw, after.summary.console.iapTrxKrw);
  const referrers = new Set([...before.referrers, ...after.referrers].map((row) => row.dimension));
  const share = (doc: OrgReportDocument, dimension: string) => {
    const row = doc.referrers.find((item) => item.dimension === dimension);
    return row ? Number((row.rate * 100).toFixed(10)) : null;
  };
  for (const dimension of referrers) compare(`${dimension} 유입 비율(%)`, share(before, dimension), share(after, dimension));
  for (const app of after.apps) compare(`${app.displayName} 활성(명)`, before.apps.find((row) => row.slug === app.slug)?.ga4?.dau ?? null, app.ga4?.dau ?? null);
  for (const series of after.edition?.providerMetrics ?? []) {
    const match = before.edition?.providerMetrics.find((row) => row.appId === series.appId && row.source === series.source && row.account === series.account && row.resource === series.resource && row.reportType === series.reportType && row.metric === series.metric && row.segment === series.segment && row.currency === series.currency && row.timeZone === series.timeZone);
    const latest = series.points.at(-1);
    if (latest) compare(`${series.appName} ${series.metric}${series.segment ? ` · ${series.segment}` : ""} ${latest.day} ${series.currency ?? series.unit}`, match?.points.find((row) => row.day === latest.day)?.value ?? null, latest.value);
  }
  const known = (doc: OrgReportDocument) => doc.edition?.cohorts.reduce((sum, cohort) => sum + cohort.values.filter((cell) => cell.returned !== null).length, 0) ?? 0;
  compare("잔존 코호트 복귀 수 확보 칸", known(before), known(after));
  for (const cohort of after.edition?.cohorts ?? []) for (const cell of cohort.values) {
    const prior = before.edition?.cohorts.find((row) => row.appId === cohort.appId && row.cohortDate === cohort.cohortDate)?.values.find((row) => row.day === cell.day);
    if (prior && prior.returned !== cell.returned) compare(`${cohort.appName} ${cohort.cohortDate} D${cell.day} 복귀(명)`, prior.returned ?? "아직 확인 전", cell.returned ?? "아직 확인 전");
  }
  for (const source of after.edition?.sources ?? []) {
    const prior = before.edition?.sources.find((row) => row.appId === source.appId && row.source === source.source && row.reportType === source.reportType);
    if (prior && prior.state !== source.state) compare(`${source.appName} ${source.source} ${source.reportType} 수집 상태`, sourceStateLabel(prior.state), sourceStateLabel(source.state));
  }
  for (const point of after.edition?.trend ?? []) {
    const prior = before.edition?.trend.find((row) => row.date === point.date);
    if (!prior) continue;
    for (const [key, label] of Object.entries({ ga4Dau: "활성(명)", ga4NewUsers: "신규(명)", adCompletions: "광고 완료(건)", consoleDau: "토스 이용자(명)", consoleIaaKrw: "광고 추정 수익(KRW)", consoleIapTrxKrw: "구매 거래액(KRW)" })) {
      compare(`${point.date} 추이 ${label}`, prior[key as keyof typeof prior], point[key as keyof typeof point]);
    }
  }
  if (JSON.stringify(before.costs?.figures ?? null) !== JSON.stringify(after.costs?.figures ?? null)) changes.push({ label: "월 누적 비용·잔액", before: before.costs?.summaryLines.join(" · ") ?? "미수집", after: after.costs?.summaryLines.join(" · ") ?? "미수집" });
  // 이전 버전 링크와 함께 비교표·판정·근거의 갱신을 누락 없이 알린다.
  if (!changes.length && !sameReportFacts(before, after)) changes.push({ label: "비교표·판정·근거 갱신", before: "이전 발행본의 값·판정·수집 범위", after: "새 발행본의 값·판정·수집 범위 · 정정 전후 링크에서 대조" });
  return changes;
}


// ── Slack 본문 ─────────────────────────────────────────────────────────────
// 제목 한 줄 뒤에 섹션 제목과 목록만 둔다. 값은 굵게, 전일 대비는 이모지로 표기한다.
// 문단끼리 바로 붙이지 않는다. 목록 뒤 문단은 빈 줄로 띄워 앞 항목에 이어 붙지 않게 한다.

const LISTING_LIMIT = 6;
const people = count("명"), times = count("회"), seconds = count("초");

/** 전 앱이 수집된 날만 값이 있는 추이에서, 기준일 합계와 같은 집합일 때만 전일 값을 꺼낸다. */
function trendPrevious(doc: OrgReportDocument, key: "ga4NewUsers" | "adCompletions", current: number): number | null {
  const trend = doc.edition?.trend ?? [];
  const today = trend.find((point) => point.date === doc.refDate);
  if (today?.[key] !== current) return null;
  return trend.find((point) => point.date === shiftMetricDay(doc.refDate, -1))?.[key] ?? null;
}

function movementLines(doc: OrgReportDocument): string[] {
  if (!doc.summary.ga4.apps && !doc.apps.some((app) => app.listings.some((l) => l.dau !== null))) return ["- ⚠️ 판단 자료 부족 · 기준일 지표 미수집"];
  const rows = [...doc.movements]
    .filter((row) => (row.verdict === "lowlight" || row.verdict === "highlight") && !["console_iaa", "console_iap"].includes(row.metricKey))
    .sort((a, b) => b.score - a.score).slice(0, 3);
  if (!rows.length) return [`- ${TREND.flat} 기준선을 넘는 변화 없음`];
  return rows.map((row) => {
    const spec = METRIC_SPECS.find((item) => item.key === row.metricKey);
    const format = spec?.format ?? ((value: number) => value.toLocaleString("ko-KR"));
    const change = row.change === null ? "" : ` ${row.change > 0 ? "+" : ""}${Math.round(row.change * 10) / 10}${spec?.pointScale ? "%p" : "%"}`;
    return `- ${row.verdict === "highlight" ? TREND.up : TREND.down} ${plainName(row.label)} ${spec?.ko ?? row.metricKey} ${bold(format(row.latest))}${change}${row.baseline === null ? "" : ` · 평소 ${format(row.baseline)}`}`;
  });
}

export function renderDailyEdition(doc: OrgReportDocument, version: number): string {
  const ga4 = doc.summary.ga4;
  const lines = [bold(`📊 일간 지표 보고 · ${doc.refDate} · v${version}${doc.published?.corrections ? " · 정정" : ""}`), ""];
  lines.push(ga4.apps ? `${bold("GA4")} · ${ga4.apps}개 앱` : bold("GA4"));
  if (ga4.apps) lines.push(
    `- 활성 사용자 ${bold(people(ga4.dau))}${changeMark(ga4.dau, ga4.dauPrev, people)}`,
    `- 신규 사용자 ${bold(people(ga4.newUsers))}${changeMark(ga4.newUsers, trendPrevious(doc, "ga4NewUsers", ga4.newUsers), people)}`,
    `- 보상형 광고 완료 ${bold(times(ga4.adCompletions))}${changeMark(ga4.adCompletions, trendPrevious(doc, "adCompletions", ga4.adCompletions), times)}`,
  );
  else lines.push("- ⚠️ 기준일 지표 미수집");
  if (doc.retention?.d1Pct != null) lines.push(`- D1 잔존율 ${bold(count("%")(doc.retention.d1Pct))} · ${shortDay(doc.retention.cohortDate, doc.refDate)} 신규 ${people(doc.retention.users)} 코호트`);

  const listings = doc.apps
    .flatMap((app) => app.listings.filter((l) => l.dau !== null || l.avgSessionSec != null).map((listing) => ({ app, listing })))
    .sort((a, b) => (b.listing.dau ?? -1) - (a.listing.dau ?? -1));
  if (listings.length) {
    lines.push("", bold("앱인토스"));
    for (const { app, listing } of listings.slice(0, LISTING_LIMIT)) {
      const values = [
        listing.dau !== null ? `활성 ${bold(people(listing.dau))}` : null,
        listing.avgSessionSec != null ? `평균 이용 시간 ${bold(seconds(Math.round(listing.avgSessionSec)))}` : null,
      ].filter(Boolean).join(" · ");
      lines.push(`- ${plainName(app.displayName)}${listing.label ? ` (${plainName(listing.label)})` : ""} ${values}${listing.date === doc.refDate ? "" : ` · ${shortDay(listing.date, doc.refDate)} 기준`}`);
    }
    if (listings.length > LISTING_LIMIT) lines.push(`- 외 ${listings.length - LISTING_LIMIT}개 리스팅`);
  }
  const usage = doc.edition?.providerMetrics.find((series) => series.metric === "session_seconds");
  const usagePoint = usage?.points.find((p) => p.day === usage.assessmentDay) ?? usage?.points.at(-1);
  if (usage && usagePoint?.value != null && !listings.some(({ listing }) => listing.avgSessionSec != null)) {
    lines.push("", bold("스토어"), `- ${plainName(usage.appName)} · ${sourceLabel(usage.source)} ${METRIC_DICTIONARY.session_seconds.label} ${bold(seconds(usagePoint.value))} · ${providerDay(usagePoint.day, usage.timeZone, doc.refDate)}`);
  }

  lines.push("", bold("주목할 변화"), ...movementLines(doc));
  const changes = editionChanges(doc).slice(0, 3);
  if (changes.length) lines.push("", bold("✏️ 정정"), ...changes.map((c) => `- ${c.label} ${bold(`${c.before} → ${c.after}`)}`));
  return lines.join("\n");
}
function editionChanges(doc: OrgReportDocument) { return (doc.edition?.changes ?? []).filter((c) => !/수집|비용|잔액|거래|수익/.test(c.label)); }

export function financialReportFacts(doc: OrgReportDocument) { return { summary: doc.summary.console, refDate: doc.consoleMeta.refDate, costs: doc.costs ? { month: doc.costs.month, figures: doc.costs.figures, summaryLines: doc.costs.summaryLines } : null, provider: financialProviderFacts(doc) }; }

const SOURCE_LABELS: Record<string, string> = { "apple-analytics": "App Store", "play-reports": "Google Play", admob: "AdMob" };
const sourceLabel = (source: string) => SOURCE_LABELS[source] ?? source;
const ZONE_LABELS: Record<string, string> = { "Asia/Seoul": "", "America/Los_Angeles": "PT", UTC: "UTC", "Etc/UTC": "UTC" };
/** 공급자 날짜는 보고 기준일·한국 시각과 다를 때만 밝힌다. */
function providerDay(day: string, timeZone: string, refDate: string) {
  const zone = ZONE_LABELS[timeZone] ?? timeZone;
  return day === refDate && !zone ? "" : `${shortDay(day, refDate)}${zone ? ` ${zone}` : ""}`;
}
const usd = (value: number) => `$${value.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
function money(currency: string) {
  if (currency === "KRW") return won;
  if (currency === "USD") return usd;
  return (value: number) => `${value.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${currency}`;
}
const comparable = (point: { value: number | null; state: string; valueStatus: string } | undefined) =>
  !!point && point.value !== null && point.valueStatus !== "provisional" && ["observed", "empty"].includes(point.state);

/** 미설정은 숨기지 않고 한 줄로 모은다. 조회 실패는 경고로 따로 드러낸다. */
function costLines(costs: NonNullable<OrgReportDocument["costs"]>): string[] {
  const { figures } = costs, rows: string[] = [], unset: string[] = [], failed: string[] = [], unknown: string[] = [];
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
  const warnings = costs.warnings.length ? ["", `⚠️ 비용 경고 ${costs.warnings.length}건 · ${costs.warnings.map((w) => w.title).join(" · ")}`] : [];
  return [`${bold("이번 달 비용")} · ${costs.month}`, ...rows, ...warnings];
}

export function renderFinancialEdition(doc: OrgReportDocument): string {
  const c = doc.summary.console, consoleDay = doc.consoleMeta.refDate;
  const ready = c.listings > 0 && consoleDay !== null;
  const basis = consoleDay === null ? " · 기준일 미확인" : consoleDay === doc.refDate ? "" : ` · ${shortDay(consoleDay, doc.refDate)} 기준`;
  const lines = [bold(`💰 일간 재무 보고 · ${doc.refDate}`), "",
    `${bold("앱인토스")}${basis}`,
    `- 광고 추정 수익 ${figure(ready ? c.iaaKrw : null, won)}${ready ? changeMark(c.iaaKrw, c.iaaPrevKrw, won) : ""}`,
    `- 결제 거래액 ${figure(ready ? c.iapTrxKrw : null, won)}${ready && c.payingUsers ? ` · 결제자 ${people(c.payingUsers)}` : ""}`,
    `- 결제 정산액 ${figure(ready ? c.iapSettlementKrw : null, won)}`,
  ];
  const provider = financialProviderFacts(doc);
  if (provider.length) {
    lines.push("", bold("스토어·광고 공급자"));
    for (const series of provider) {
      const format = money(series.currency), day = providerDay(series.point.day, series.timeZone, doc.refDate);
      const value = series.point.value === null ? "미수집" : `${bold(format(series.point.value))}${series.point.valueStatus === "provisional" ? " 잠정" : ""}`;
      lines.push(`- ${plainName(series.appName)} · ${sourceLabel(series.source)} ${METRIC_DICTIONARY[series.metric].label}${series.segment ? ` (${series.segment})` : ""} ${value}${changeMark(comparable(series.point) ? series.point.value : null, series.previous, format)}${day ? ` · ${day}` : ""}`);
    }
  }
  if (doc.costs) lines.push("", ...costLines(doc.costs));
  return lines.join("\n");
}

function financialProviderFacts(doc: OrgReportDocument) {
  return (doc.edition?.providerMetrics ?? []).filter((s) => s.currency !== null && METRIC_DICTIONARY[s.metric].unit === "통화").flatMap((s) => {
    const point = s.points.find((p) => p.day === s.assessmentDay) ?? s.points.at(-1);
    if (!point) return [];
    const before = s.points.find((p) => p.day === shiftMetricDay(point.day, -1));
    return [{ appName: s.appName, source: s.source, metric: s.metric, segment: s.segment, timeZone: s.timeZone, currency: s.currency!, point: { day: point.day, value: point.value, state: point.state, valueStatus: point.valueStatus }, previous: comparable(before) ? before!.value : null }];
  });
}
