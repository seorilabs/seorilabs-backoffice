import { bold, count, money, plainName, shortDay } from "@/lib/report/digest-format";
import { monthTotals, newRevenue, revenueWindow, type NewRevenue, type RevenueCategory, type RevenueCell } from "./revenue";

/** 스토어마다 어디까지 확인했는지. 없는 자료를 0으로 읽지 않게 보고 맨 아래에 싣는다. */
export interface RevenueBasis {
  appStore: { through: string | null; failed: number; waiting: number; unclassified: number };
  /** denied는 판매 자료를 볼 권한이 없는 계정 수, missing은 이번 달 파일이 없는 계정 수. */
  play: { failed: boolean; denied: number; missing: number; updatedDay: string | null };
  kdp: { failed: boolean; through: string | null };
}
const sections: Array<{ category: RevenueCategory; title: string; noun: string; correction: string; limit: number }> = [
  { category: "app", title: "📱 앱 판매", noun: "판매", correction: "환불·정정", limit: 10 },
  { category: "book", title: "📚 책 판매", noun: "판매", correction: "환불·정정", limit: 10 },
  { category: "iap", title: "💎 인앱결제", noun: "결제", correction: "환불·정정", limit: 10 },
  { category: "ad", title: "📺 광고", noun: "수익", correction: "정정", limit: 5 },
];
const NAME_LIMIT = 60;
const amountText = (currency: string, value: string) => money(currency)(Number(value));
const dayText = (day: string, reportDay: string) => day.length === 7 ? `${Number(day.slice(5))}월` : shortDay(day, reportDay);
const values = (row: Pick<NewRevenue, "unit" | "units" | "currency" | "amount">) => [
  row.unit !== null && row.units !== null ? count(row.unit)(row.units) : null,
  row.currency !== null && row.amount !== null ? amountText(row.currency, row.amount) : null,
].filter(Boolean).join(" · ");

function itemLine(row: NewRevenue, correction: string, reportDay: string): string {
  const negative = Number(row.amount ?? 0) < 0 || (row.units ?? 0) < 0;
  const name = row.product.length > NAME_LIMIT ? `${row.product.slice(0, NAME_LIMIT)}…` : row.product;
  const days = row.firstDay === row.lastDay ? dayText(row.firstDay, reportDay) : `${dayText(row.firstDay, reportDay)}~${dayText(row.lastDay, reportDay)}`;
  const net = row.net !== null && row.currency !== null ? ` (수수료 뒤 ${amountText(row.currency, row.net)})` : "";
  return `- ${negative ? `${correction} ` : ""}${plainName(name)} · ${row.store} ${bold(values(row))}${net} · ${days}`;
}
function restLine(rows: NewRevenue[]): string {
  const amounts = new Map<string, number>();
  for (const row of rows) if (row.currency !== null && row.amount !== null) amounts.set(row.currency, (amounts.get(row.currency) ?? 0) + Number(row.amount));
  return [`- 외 ${rows.length}개`, ...[...amounts].map(([currency, value]) => money(currency)(value))].join(" · ");
}

function basisLines(basis: RevenueBasis, month: string, reportDay: string): string[] {
  const { appStore, play, kdp } = basis, day = (value: string) => shortDay(value, reportDay), monthLabel = `${Number(month.slice(5))}월`;
  const apple = [appStore.failed ? `${appStore.failed}개 앱 수집 실패` : null, appStore.waiting ? `${appStore.waiting}개 앱 자료 대기` : null, appStore.unclassified ? `종류를 모르는 구매 ${appStore.unclassified}건 제외` : null].filter(Boolean).map((note) => ` · ${note}`).join("");
  const delay = "판매 뒤 3~7일에 반영", missing = play.missing ? ` · 계정 ${play.missing}개는 파일 없음` : "";
  return [
    appStore.through === null ? `- ⚠️ App Store 미수집${apple}` : `- ${appStore.failed || appStore.unclassified ? "⚠️ " : ""}App Store ${day(appStore.through)}까지${apple}`,
    ...(play.denied ? [`- ⚠️ Google Play 계정 ${play.denied}개는 판매 자료를 볼 권한 없음 · Play Console의 재무 데이터 보기 권한 확인 필요`] : []),
    ...(play.failed ? [`- ⚠️ Google Play 최근 수집 실패 · ${play.updatedDay ? `${day(play.updatedDay)} 파일 기준` : "확인된 자료 없음"}${missing}`]
      : play.updatedDay ? [`- Google Play ${monthLabel} 파일 ${day(play.updatedDay)} 갱신${missing} · ${delay}`]
      : play.missing ? [`- Google Play ${play.denied ? `나머지 계정 ${play.missing}개는 ` : ""}${monthLabel} 판매 파일 없음 · ${delay}`] : []),
    kdp.failed ? `- ⚠️ KDP 최근 수집 실패 · ${kdp.through ? `${day(kdp.through)}까지` : "확인된 자료 없음"}` : `- KDP ${kdp.through ? `${day(kdp.through)}까지` : "자료 없음"} · 예상 로열티`,
  ];
}

/** 지난 보고 뒤 새로 확인된 것만 싣고 월 누적을 붙인다. 첫 보고는 이번 달 전체를 싣는다. */
export function renderRevenueReport(input: { day: string; cells: readonly RevenueCell[]; previous: readonly RevenueCell[] | null; basis: RevenueBasis }): string {
  const { month, from } = revenueWindow(input.day);
  const baseline = input.previous ?? input.cells.filter((cell) => cell.day.slice(0, 7) < month);
  const fresh = newRevenue(input.cells, baseline, from);
  const lines = [bold(`💰 수익 보고 · ${input.day}`)];
  if (input.previous === null) lines.push("", "첫 보고라 이번 달 전체를 싣습니다. 다음 보고부터 새로 확인된 것만 싣습니다.");
  for (const section of sections) {
    const totals = monthTotals(input.cells, section.category, month);
    const total = [...totals.units.map((row) => count(row.unit)(row.value)), ...totals.amounts.map((row) => amountText(row.currency, row.value))];
    lines.push("", `${bold(section.title)} · ${Number(month.slice(5))}월 ${total.length ? total.join(" · ") : `확인된 ${section.noun} 없음`}`);
    const rows = fresh.filter((row) => row.category === section.category)
      .sort((a, b) => (a.currency ?? "~").localeCompare(b.currency ?? "~") || Math.abs(Number(b.amount ?? 0)) - Math.abs(Number(a.amount ?? 0)));
    // 한 개만 남기면 "외 1개"가 그 항목보다 길어진다.
    const shown = rows.length > section.limit + 1 ? rows.slice(0, section.limit) : rows;
    lines.push(...shown.map((row) => itemLine(row, section.correction, input.day)));
    if (shown.length < rows.length) lines.push(restLine(rows.slice(shown.length)));
    if (!rows.length && total.length) lines.push(`- 새로 확인된 ${section.noun} 없음`);
  }
  lines.push("", bold("집계 기준"), ...basisLines(input.basis, month, input.day));
  return lines.join("\n");
}
