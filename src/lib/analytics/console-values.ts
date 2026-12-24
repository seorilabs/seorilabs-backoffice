/** 하나라도 미확인이면 부분 합계를 완전한 합계로 표시하지 않는다. */
export function sumConsoleValues(values: readonly (number | null | undefined)[]): number | null {
  if (!values.length || values.some((value) => value == null)) return null;
  const known = values.filter((value): value is number => value != null);
  return known.reduce((sum, value) => sum + value, 0);
}
