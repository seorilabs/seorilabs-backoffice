import assert from "node:assert/strict";
import test from "node:test";
import {
  dailyReportContext,
  baselineOf,
  evaluateMovement,
  median,
  metricHighlightDedupeKey,
  movementsFromSeries,
  rankMovements,
  renderHighlightReport,
  type Movement,
  type PortfolioTotals,
} from "@/lib/core/metric-highlights";

const REF = "2026-08-28";

function movement(
  overrides: Partial<Parameters<typeof evaluateMovement>[0]> = {},
): Movement {
  return evaluateMovement({
    label: "행복 농장 타이쿤",
    metricKey: "ga4_dau",
    latest: 420,
    baseline: 250,
    date: REF,
    ...overrides,
  });
}

test("기준선은 하루짜리 튐에 흔들리지 않게 중앙값을 쓴다", () => {
  assert.equal(median([1, 2, 3]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  // 하루만 10배로 튀어도 기준선은 제자리다.
  assert.equal(baselineOf([100, 100, 100, 5_000, 100]), 100);
});

test("관측일이 모자라면 기준선을 세우지 않는다", () => {
  assert.equal(baselineOf([10, 10, 10]), null);
  assert.equal(baselineOf([10, 10, 10, 10]), 10);
  // null(미수집)은 표본에서 빠진다.
  assert.equal(baselineOf([10, null, 10, null, 10]), null);
  assert.equal(baselineOf([10, null, 10, 10, 10]), 10);
  // 기준선은 직전 7일까지만 본다.
  assert.equal(baselineOf([1, 1, 1, 1, 1, 1, 1, 9_999]), 1);
});

test("표본이 작은 앱은 판정하지 않는다", () => {
  // DAU 기준선 5 미만 — 2명이 4명이 된 것은 소식이 아니다.
  assert.equal(movement({ latest: 4, baseline: 2 }).verdict, "insufficient");
  assert.equal(movement({ baseline: null, latest: 7 }).verdict, "insufficient");
});

test("창 전체가 0 인 지표는 표본 부족이 아니라 미집계다", () => {
  // 광고가 없는 앱의 광고 수익까지 "표본 부족"으로 세면 리포트가 0 으로 뒤덮인다.
  assert.equal(
    movement({ metricKey: "console_iaa", latest: 0, baseline: 0 }).verdict,
    "absent",
  );
  assert.equal(
    movement({ metricKey: "console_iap", latest: 0, baseline: null }).verdict,
    "absent",
  );
  // 값이 있다가 0 이 된 것은 미집계가 아니라 실제 하락이다.
  assert.equal(
    movement({ metricKey: "console_iaa", latest: 0, baseline: 200 }).verdict,
    "lowlight",
  );
});

test("상대 변화만으로는 작은 수의 잡음을 막지 못해 절대 변화도 함께 본다", () => {
  // 기준선 6 → 9 는 +50% 지만 3명 차이다. 절대 임계 3명을 딱 채워야 소식이 된다.
  assert.equal(movement({ latest: 9, baseline: 6 }).verdict, "highlight");
  assert.equal(
    movement({ latest: 8, baseline: 6 }).verdict,
    "flat",
    "2명 차이는 잡음",
  );
  // 콘솔 광고 수익도 마찬가지 — 14원이 20원이 된 것은 +43% 지만 소식이 아니다.
  assert.equal(
    movement({ metricKey: "console_iaa", latest: 20, baseline: 14 }).verdict,
    "insufficient",
  );
  assert.equal(
    movement({ metricKey: "console_iaa", latest: 219, baseline: 60 }).verdict,
    "highlight",
  );
});

test("모수가 작은 잔존율은 값이 크게 흔들려도 판정하지 않는다", () => {
  const base = { metricKey: "ga4_d1", latest: 47, baseline: 25 } as const;
  // 신규 3명 코호트의 D1 47% 는 한두 명이 만든 숫자다.
  assert.equal(movement({ ...base, sample: 3 }).verdict, "insufficient");
  assert.equal(
    movement({ ...base, sample: undefined }).verdict,
    "insufficient",
  );
  // 코호트가 충분하면 같은 값이 하이라이트가 된다.
  assert.equal(movement({ ...base, sample: 40 }).verdict, "highlight");
});

test("없던 것이 뚜렷하게 생기면 신규 하이라이트로 올린다", () => {
  const first = movement({
    metricKey: "console_iap",
    latest: 24_000,
    baseline: 0,
  });
  assert.equal(first.verdict, "highlight");
  assert.equal(first.change, null);
  assert.ok(first.score > 0);
  // 기준선 0 이라도 임계에 못 미치면 표본 부족이다.
  assert.equal(
    movement({ metricKey: "console_iap", latest: 300, baseline: 0 }).verdict,
    "insufficient",
  );
});

test("임계 미만 변동은 하이라이트도 로우라이트도 아니다", () => {
  const flat = movement({ latest: 270, baseline: 250 }); // +8%
  assert.equal(flat.verdict, "flat");
  assert.equal(flat.score, 0);
});

test("상승은 하이라이트, 하락은 로우라이트로 갈린다", () => {
  const up = movement({ latest: 420, baseline: 250 });
  assert.equal(up.verdict, "highlight");
  assert.equal(Math.round(up.change as number), 68);
  const down = movement({ latest: 120, baseline: 250 });
  assert.equal(down.verdict, "lowlight");
  assert.equal(Math.round(down.change as number), -52);
});

test("잔존율은 상대 변화가 아니라 %p 로 본다", () => {
  // 12% → 20% 는 상대로 +67% 지만 실제 개선은 8%p 다.
  const up = movement({
    metricKey: "ga4_d1",
    latest: 20,
    baseline: 12,
    sample: 40,
  });
  assert.equal(up.verdict, "flat", "8%p 는 임계 15%p 미만");
  const big = movement({
    metricKey: "ga4_d1",
    latest: 30,
    baseline: 12,
    sample: 40,
  });
  assert.equal(big.verdict, "highlight");
  assert.equal(Math.round(big.change as number), 18);
});

test("정렬은 변화율만이 아니라 규모까지 반영한다", () => {
  const small = movement({ label: "작은 앱", latest: 20, baseline: 10 }); // +100%, 기준선 10
  const large = movement({ label: "큰 앱", latest: 900, baseline: 500 }); // +80%, 기준선 500
  const ranked = rankMovements([small, large], "highlight");
  assert.deepEqual(
    ranked.map((m) => m.label),
    ["큰 앱", "작은 앱"],
  );
});

test("시계열에서 지표별 움직임을 뽑고 미수집 값은 건너뛴다", () => {
  const rows = [
    {
      date: new Date("2026-08-28T00:00:00Z"),
      dau: 400,
      d1Pct: null,
      newUsers: 40,
    },
    {
      date: new Date("2026-08-27T00:00:00Z"),
      dau: 100,
      d1Pct: 11,
      newUsers: 40,
    },
    {
      date: new Date("2026-08-26T00:00:00Z"),
      dau: 100,
      d1Pct: 12,
      newUsers: 40,
    },
    {
      date: new Date("2026-08-25T00:00:00Z"),
      dau: 100,
      d1Pct: 12,
      newUsers: 40,
    },
    {
      date: new Date("2026-08-24T00:00:00Z"),
      dau: 100,
      d1Pct: 12,
      newUsers: 40,
    },
  ];
  const movements = movementsFromSeries("행복 농장 타이쿤", rows, [
    { key: "ga4_dau", pick: (row) => row.dau },
    // 최신 코호트는 미성숙이므로 가장 최근의 실제 유지율 관측일을 사용한다.
    { key: "ga4_d1", pick: (row) => row.d1Pct, sample: (row) => row.newUsers },
  ]);
  assert.deepEqual(
    movements.map((m) => m.metricKey),
    ["ga4_dau", "ga4_d1"],
  );
  assert.equal(movements[0].verdict, "highlight");
  assert.equal(movements[0].date, "2026-08-28");
  assert.equal(movements[1].date, "2026-08-27");
  assert.equal(
    movements[1].verdict,
    "insufficient",
    "성숙 코호트 기준선이 네 날짜 미만이면 판정하지 않는다",
  );
  assert.deepEqual(
    movementsFromSeries(
      "미수집",
      rows.map((row) => ({ ...row, d1Pct: null })),
      [{ key: "ga4_d1", pick: (row) => row.d1Pct }],
    ),
    [],
  );
  assert.deepEqual(movementsFromSeries("빈 앱", [], []), []);
});

const TOTALS: PortfolioTotals = {
  ga4Dau: { latest: 1_234, previous: 1_180, apps: 12 },
};

test("리포트는 중요한 앱과 비교 결론부터 읽히고 원시 처리 건수는 싣지 않는다", () => {
  const text = renderHighlightReport({
    refDate: REF,
    totals: TOTALS,
    movements: [
      movement({ label: "행복 농장 타이쿤", latest: 420, baseline: 250 }),
      movement({
        label: "크로스워드",
        metricKey: "console_iaa",
        latest: 400,
        baseline: 4_000,
      }),
      movement({ label: "무변동 앱", latest: 260, baseline: 250 }),
      movement({ label: "작은 앱", latest: 4, baseline: 2 }),
      movement({
        label: "광고 없는 앱",
        metricKey: "console_iap",
        latest: 0,
        baseline: 0,
      }),
    ],
  });
  // "(D-1)" 을 박아 두면 소급 재계산이나 기준일이 밀린 날에도 어제라고 적힌다.
  assert.match(text.split("\n")[0], /크로스워드.*광고 수익.*감소/);
  assert.ok(
    text.includes("GA4 DAU 합계 1,234명 (전일 1,180명 · +4.6%) · 대상 12개 앱"),
  );
  assert.ok(text.includes("🟢 **하이라이트**"));
  assert.ok(
    text.includes("1. **행복 농장 타이쿤** · GA4 DAU 420명 (기준 250명, +68%)"),
  );
  assert.ok(text.includes("🔴 **로우라이트**"));
  assert.ok(
    text.includes(
      "1. **크로스워드** · 콘솔 광고 수익 ₩400 (기준 ₩4,000, -90%)",
    ),
  );
  // "미집계"가 아니라 "무활동"이다. 수집 여부는 원장이 따로 말한다 — 광고 없는 앱의
  // 광고 수익이 0 인 것을 "수집이 안 됐다"로 읽으면 배선을 뒤지게 된다.
  assert.doesNotMatch(text, /판정 \d+건|표본 부족 \d+/);
});

test("해설은 목록 뒤에 붙고, 없으면 리포트 구조가 그대로다", () => {
  const base = {
    refDate: REF,
    totals: TOTALS,
    movements: [
      movement({ label: "행복 농장 타이쿤", latest: 420, baseline: 250 }),
    ],
  };
  const without = renderHighlightReport(base);
  assert.ok(!without.includes("🧠"));

  const withText = renderHighlightReport({
    ...base,
    narrative: "체스 하락이 두 소스에서 함께 나타난다.",
  });
  assert.ok(withText.includes("체스 하락이 두 소스에서 함께 나타난다."));
  assert.ok(
    withText.indexOf("🟢 **하이라이트**") < withText.indexOf("체스 하락"),
  );
  assert.doesNotMatch(withText, /원인 확정|추가 확인 필요|분석 진행/);
});

test("해설이 null·빈 문자열이면 붙이지 않는다", () => {
  for (const narrative of [null, undefined, ""]) {
    const text = renderHighlightReport({
      refDate: REF,
      totals: TOTALS,
      movements: [],
      narrative,
    });
    assert.ok(!text.includes("🧠"), String(narrative));
  }
});

test("움직임이 없으면 없다고 말한다", () => {
  const text = renderHighlightReport({
    refDate: REF,
    totals: TOTALS,
    movements: [],
  });
  assert.ok(text.includes("임계를 넘은 변동 없음"));
  assert.ok(!text.includes("🟢"));
  assert.ok(!text.includes("🔴"));
});

test("기준일보다 오래된 스냅샷은 그 날짜를 함께 찍는다", () => {
  const text = renderHighlightReport({
    refDate: REF,
    totals: TOTALS,
    movements: [
      movement({
        label: "지연 앱",
        metricKey: "console_dau",
        latest: 300,
        baseline: 100,
        date: "2026-08-25",
      }),
    ],
  });
  assert.ok(text.includes("⏳2026-08-25"), text);
});

test("전일 합계가 없으면 변화율을 지어내지 않는다", () => {
  const text = renderHighlightReport({
    refDate: REF,
    totals: {
      ga4Dau: { latest: 100, previous: null, apps: 1 },
    },
    movements: [],
  });
  assert.ok(text.includes("GA4 DAU 합계 100명 · 대상 1개 앱"));
});

test("리포트는 기준일 기준 하루 1건이다", () => {
  assert.equal(metricHighlightDedupeKey(REF), "metric-highlight:2026-08-28");
});

test("보고서 링크가 있으면 푸터로 붙고 없으면 리포트가 그대로다", () => {
  const base = { refDate: REF, totals: TOTALS, movements: [] };
  const withLink = renderHighlightReport({
    ...base,
    reportUrl: `https://backoffice.example.com/report?date=${REF}`,
  });
  assert.ok(
    withLink.endsWith(`🔗 https://backoffice.example.com/report?date=${REF}`),
  );
  for (const reportUrl of [undefined, null, ""]) {
    assert.ok(
      !renderHighlightReport({ ...base, reportUrl }).includes("🔗"),
      String(reportUrl),
    );
  }
});

// ── 커버리지 표기: 낮은 합계를 실제 감소로 읽지 않게 하는 재료 ──────────────

const ASOF_FINAL = {
  day: REF,
  verdict: "final" as const,
  observed: 12,
  expected: 12,
  missing: [],
  missingWeightShare: 0,
  sealed: true,
};

test("확정이면 머리말에 확정을 달고 분모를 함께 싣는다", () => {
  const text = renderHighlightReport({
    refDate: REF,
    totals: TOTALS,
    movements: [],
    asOf: ASOF_FINAL,
  });
  assert.equal(
    text.split("\n")[0],
    "**비교 가능한 자료에서 중요 기준을 넘은 지표 변화가 없습니다.**",
  );
  assert.ok(text.includes("· 대상 12/12개 앱"), text);
  assert.ok(!text.includes("미관측"), text);
});

test("잠정이면 무엇이 빠졌는지를 같은 화면에 적는다 — 09-13 실측 형태", () => {
  const text = renderHighlightReport({
    refDate: REF,
    totals: { ...TOTALS, ga4Dau: { latest: 15, previous: null, apps: 2 } },
    movements: [],
    asOf: {
      day: REF,
      verdict: "provisional",
      observed: 2,
      expected: 9,
      missing: [
        { targetKey: "lizard-tycoon", state: "not_landed", weight: 107 },
      ],
      missingWeightShare: 0.88,
      sealed: false,
    },
    gapNames: ["도마뱀 테라리움"],
  });
  assert.equal(
    text.split("\n")[0],
    "**현재 확보한 자료로 중요한 지표 변화를 판단하기 어렵습니다.**",
  );
  assert.ok(text.includes("· 대상 2/9개 앱"), text);
  assert.doesNotMatch(text, /미관측 1개|수집 실패/);
  // 전일 합이 없으면 GA4 줄에서 변화율 문구 자체가 빠진다(일부만 센 전날과 비교하지 않는다).
  const ga4Line = text
    .split("\n")
    .find((line) => line.startsWith("GA4 DAU 합계"))!;
  assert.equal(ga4Line, "GA4 DAU 합계 15명 · 대상 2/9개 앱");
});

test("asOf 가 없으면 기존 표기를 유지한다(원장 백필 전)", () => {
  const text = renderHighlightReport({
    refDate: REF,
    totals: TOTALS,
    movements: [],
  });
  assert.equal(
    text.split("\n")[0],
    "**비교 가능한 자료에서 중요 기준을 넘은 지표 변화가 없습니다.**",
  );
  assert.ok(text.includes("· 대상 12개 앱"), text);
});

test("일간 출시 기록은 내부 식별자 대신 앱, 마켓, 확인한 상태를 보여 준다", async () => {
  const opaqueIds = ["0123456789abcdef".repeat(4), "f8fe3c3c-29ed-4b4d-8cbb-8cb667b6baf0"];
  const db = {
    operationalIncident: { findMany: async () => [] },
    storeReviewSubmissionObservation: { findMany: async () => opaqueIds.map((externalVersionId, index) => ({
      app: { displayName: "예시 앱" }, store: index === 0 ? "GOOGLE_PLAY" : "APP_STORE",
      externalVersionId, stateLabel: index === 0 ? "프로덕션 공개 확인" : "심사 중", contentHash: "matched", notifiedHash: "matched",
    })) },
  } as unknown as Parameters<typeof dailyReportContext>[1];
  const out = await dailyReportContext("2026-10-17", db);
  assert.deepEqual(out.context, ["- 예시 앱, Google Play, 프로덕션 공개 확인", "- 예시 앱, App Store, 심사 중"]);
  assert.deepEqual(out.contextFacts.map((fact) => fact.value), out.context);
  for (const id of opaqueIds) assert.ok(!JSON.stringify(out).includes(id));
});

test("일간 출시 문구를 바꿔도 전달하지 않은 관측과 상태가 다른 관측을 제외한다", async () => {
  const db = {
    operationalIncident: { findMany: async () => [] },
    storeReviewSubmissionObservation: { findMany: async () => [
      { app: { displayName: "예시 앱" }, store: "GOOGLE_PLAY", externalVersionId: "private-id", stateLabel: "공개 확인", contentHash: "new", notifiedHash: "old" },
    ] },
  } as unknown as Parameters<typeof dailyReportContext>[1];
  const out = await dailyReportContext("2026-10-17", db);
  assert.deepEqual(out.context, []);assert.deepEqual(out.contextFacts, []);
});
