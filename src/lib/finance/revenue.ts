import { Prisma } from "@prisma/client";
import { shiftMetricDay } from "@/lib/analytics/metric-day";

export type RevenueCategory = "app" | "book" | "iap" | "ad";

/** 하루 동안 한 스토어에서 한 상품이 번 것. 금액은 통화별로 나누고 환산하지 않는다. */
export interface RevenueCell {
  category: RevenueCategory;
  store: string;
  /** 표시 이름이 바뀌어도 같은 상품으로 비교하는 고정 식별자. */
  id: string;
  product: string;
  /** YYYY-MM-DD. 원천이 월 단위로만 주면 YYYY-MM. */
  day: string;
  unit: string | null;
  units: number | null;
  currency: string | null;
  amount: string | null;
  /** 원천이 수수료를 뺀 금액을 함께 줄 때만 있다. */
  net: string | null;
}
export interface NewRevenue extends Omit<RevenueCell, "day"> { firstDay: string; lastDay: string }

/** 보고일 전날이 속한 달을 누적하고, 늦게 들어온 판매를 찾으려고 앞달까지 비교한다. */
export function revenueWindow(reportDay: string) {
  const through = shiftMetricDay(reportDay, -1), month = through.slice(0, 7);
  const from = `${shiftMetricDay(`${month}-01`, -1).slice(0, 7)}-01`;
  return { month, from, through };
}

const zero = new Prisma.Decimal(0);
const sum = (a: string | null, b: string | null, sign = 1) => a === null && b === null ? null : new Prisma.Decimal(a ?? 0).plus(new Prisma.Decimal(b ?? 0).times(sign)).toFixed();
const productKey = (cell: Omit<RevenueCell, "day">) => JSON.stringify([cell.category, cell.store, cell.id, cell.unit, cell.currency]);

/** 같은 날 같은 상품을 한 칸으로 합친다. */
export function mergeRevenue(cells: readonly RevenueCell[]): RevenueCell[] {
  const merged = new Map<string, RevenueCell>();
  for (const cell of cells) {
    const key = `${productKey(cell)}:${cell.day}`, prior = merged.get(key);
    merged.set(key, prior ? { ...prior, units: prior.units === null || cell.units === null ? null : prior.units + cell.units, amount: sum(prior.amount, cell.amount), net: prior.net === null || cell.net === null ? null : sum(prior.net, cell.net) } : cell);
  }
  return [...merged.values()];
}

/** 지난 보고 때와 달라진 만큼만 상품별로 돌려준다. 환불과 정정은 음수다. */
export function newRevenue(current: readonly RevenueCell[], previous: readonly RevenueCell[], from: string): NewRevenue[] {
  const inWindow = (cell: RevenueCell) => cell.day.slice(0, 7) >= from.slice(0, 7);
  const before = new Map(mergeRevenue(previous.filter(inWindow)).map((cell) => [`${productKey(cell)}:${cell.day}`, cell]));
  const changed = new Map<string, NewRevenue>();
  const add = (cell: RevenueCell, prior: RevenueCell | undefined) => {
    const units = cell.units === null ? null : cell.units - (prior?.units ?? 0);
    const amount = cell.amount === null ? null : sum(cell.amount, prior?.amount ?? null, -1);
    if (!units && (amount === null || zero.equals(amount))) return;
    const net = cell.net === null || prior && prior.net === null ? null : sum(cell.net, prior?.net ?? null, -1);
    const key = productKey(cell), row = changed.get(key);
    const { day, ...rest } = cell;
    changed.set(key, row ? { ...row, units: row.units === null || units === null ? null : row.units + units, amount: sum(row.amount, amount), net: row.net === null || net === null ? null : sum(row.net, net),
      firstDay: day < row.firstDay ? day : row.firstDay, lastDay: day > row.lastDay ? day : row.lastDay } : { ...rest, units, amount, net, firstDay: day, lastDay: day });
  };
  for (const cell of mergeRevenue(current.filter(inWindow))) {
    const key = `${productKey(cell)}:${cell.day}`;
    add(cell, before.get(key));
    before.delete(key);
  }
  for (const gone of before.values()) add({ ...gone, units: gone.units === null ? null : 0, amount: gone.amount === null ? null : "0", net: gone.net === null ? null : "0" }, gone);
  // 날짜만 옮겨진 판매는 합이 0이라 새 판매가 아니다.
  return [...changed.values()].filter((row) => row.units || row.amount !== null && !zero.equals(row.amount));
}

export interface RevenueTotals { units: Array<{ unit: string; value: number }>; amounts: Array<{ currency: string; value: string }> }
/** 건수를 주지 않는 스토어가 섞이면 일부만 센 건수를 전체처럼 보이지 않게 뺀다. */
export function monthTotals(cells: readonly RevenueCell[], category: RevenueCategory, month: string): RevenueTotals {
  const units = new Map<string, number>(), amounts = new Map<string, string>();
  const rows = cells.filter((cell) => cell.category === category && cell.day.startsWith(month));
  for (const cell of rows) {
    if (cell.unit !== null && cell.units !== null) units.set(cell.unit, (units.get(cell.unit) ?? 0) + cell.units);
    if (cell.currency !== null && cell.amount !== null) amounts.set(cell.currency, sum(amounts.get(cell.currency) ?? null, cell.amount)!);
  }
  return {
    units: rows.some((cell) => cell.units === null) ? [] : [...units].filter(([, value]) => value).map(([unit, value]) => ({ unit, value })).sort((a, b) => a.unit.localeCompare(b.unit, "ko")),
    amounts: [...amounts].filter(([, value]) => !zero.equals(value)).map(([currency, value]) => ({ currency, value })).sort((a, b) => a.currency.localeCompare(b.currency)),
  };
}
