/**
 * Slack 정기 보고의 핵심값 표기.
 *
 * 값은 굵게, 방향은 이모지로 보여 문장을 읽지 않고도 훑을 수 있게 한다. 미수집은 굵게
 * 하지 않아 굵은 글씨가 항상 실제 관측값만 뜻하게 한다. 변화율은 같은 대상·같은 집계의
 * 비교값이 있을 때만 만든다 — 비교값이 없으면 방향 표기를 생략한다.
 */

export const TREND = { up: "📈", down: "📉", flat: "➖" } as const;

export const bold = (value: string) => `**${value}**`;

/** 값이 있으면 굵게, 없으면 평문 "미수집". */
export function figure<T>(value: T | null | undefined, format: (value: T) => string): string {
  return value === null || value === undefined ? "미수집" : bold(format(value));
}

/** 전일 대비 방향과 변화율. 비교값이 없으면 빈 문자열이다. */
export function changeMark(
  current: number | null | undefined,
  previous: number | null | undefined,
  format: (value: number) => string,
): string {
  if (current == null || previous == null) return "";
  if (previous === 0) return current === 0 ? ` ${TREND.flat}` : ` ${current > 0 ? TREND.up : TREND.down} 전일 ${format(0)}`;
  const pct = Math.round(((current - previous) / Math.abs(previous)) * 1000) / 10;
  if (pct === 0) return ` ${TREND.flat} 0%`;
  return ` ${pct > 0 ? TREND.up : TREND.down} ${pct > 0 ? "+" : "-"}${Math.abs(pct).toLocaleString("ko-KR", { maximumFractionDigits: 1 })}%`;
}

export const count = (unit: string) => (value: number) => `${value.toLocaleString("ko-KR")}${unit}`;
export const won = (value: number) => `${Math.round(value).toLocaleString("ko-KR")}원`;

/** 보고서 기준일과 같은 해의 날짜는 MM-DD 로 줄인다. */
export function shortDay(day: string, refDate: string): string {
  return day.slice(0, 4) === refDate.slice(0, 4) ? day.slice(5) : day;
}

/** 외부 입력 이름을 Markdown 강조·링크·멘션으로 해석하지 않게 한다. */
export function plainName(value: string): string {
  return value.replace(/[@<>`]/g, "").replace(/[\\*_~[\]]/g, "\\$&");
}
