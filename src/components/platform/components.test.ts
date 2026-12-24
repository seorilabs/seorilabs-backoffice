import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  PlatformAuthUserResult,
  PlatformIapConsole,
  PlatformOverviewStatus,
  PlatformPresenceView,
  PlatformRealtimeView,
  PlatformRefundReviewPanel,
  PlatformVersionDistributionView,
  isRealtimeSnapshot,
  loadAvailablePresenceSnapshot,
} from "./index";
import {
  BlastRadiusView,
  candidateVersions,
  draftsFromPolicy,
} from "./PlatformUpdateConsole";

describe("플랫폼 표현 컴포넌트", () => {
  const presenceSnapshot = {
    totalActiveSessions: 0,
    measuredAt: "2026-08-26T12:00:00Z",
    activeTtlSeconds: 150,
    apps: [],
  };

  it("Edge 정상일 때 실제 0세션을 유효한 현재값으로 그린다", () => {
    const html = renderToStaticMarkup(
      createElement(PlatformPresenceView, {
        state: "available",
        current: presenceSnapshot,
        lastHealthy: presenceSnapshot,
      }),
    );

    assert.match(html, /Edge 정상/);
    assert.match(html, /전체 활성 세션/);
    assert.match(html, />0<span[^>]*>세션/);
    assert.doesNotMatch(html, /활성 세션 알 수 없음/);
  });

  it("Edge 장애 중에는 만료 결과를 0세션으로 오인하지 않는다", () => {
    const html = renderToStaticMarkup(
      createElement(PlatformPresenceView, {
        state: "unavailable",
        current: null,
        lastHealthy: { ...presenceSnapshot, totalActiveSessions: 7 },
        error: "RPI Edge가 응답하지 않습니다.",
      }),
    );

    assert.match(html, /활성 세션 알 수 없음/);
    assert.match(html, /마지막 정상값 7 세션/);
    assert.doesNotMatch(html, /전체 활성 세션/);
    assert.doesNotMatch(html, /마지막 정상값 0 세션/);
  });

  it("Edge만 실패하면 DB 숫자를 현재값으로 채택하지 않는다", async () => {
    let dbCalled = false;
    await assert.rejects(
      loadAvailablePresenceSnapshot({
        assertEdgeReady: async () => {
          throw new Error("edge unavailable");
        },
        fetchSnapshot: async () => {
          dbCalled = true;
          return presenceSnapshot;
        },
      }),
      /edge unavailable/,
    );
    assert.equal(dbCalled, false);
  });

  it("Edge 정상·DB 실패의 부분 장애도 unknown으로 전파한다", async () => {
    await assert.rejects(
      loadAvailablePresenceSnapshot({
        assertEdgeReady: async () => undefined,
        fetchSnapshot: async () => {
          throw new Error("DB unavailable");
        },
      }),
      /DB unavailable/,
    );
  });

  const realtimeSnapshot = {
    measuredAt: "2026-09-24T03:00:00Z",
    recentMinutes: 5,
    windowMinutes: 30,
    totalRecentActiveUsers: 0,
    totalWindowActiveUsers: 0,
    apps: [
      {
        ok: true as const,
        slug: "lizard-tycoon",
        displayName: "도마뱀 타이쿤",
        recentActiveUsers: 0,
        windowActiveUsers: 0,
        versions: [],
      },
      {
        ok: false as const,
        slug: "jomul",
        displayName: "조물조물",
        error: "GA4 실시간 조회 실패: PERMISSION_DENIED",
      },
    ],
  };

  it("GA4 실시간 0명은 현재값으로, 앱별 실패는 해당 행만 알 수 없음으로 그린다", () => {
    const html = renderToStaticMarkup(
      createElement(PlatformRealtimeView, {
        state: "available",
        current: realtimeSnapshot,
        lastHealthy: realtimeSnapshot,
      }),
    );

    assert.match(html, /GA4 정상/);
    assert.match(html, />0<span[^>]*>명/);
    assert.match(html, /1개 앱 알 수 없음/);
    assert.match(html, /PERMISSION_DENIED/);
    assert.doesNotMatch(html, /활성 사용자 알 수 없음/);
  });

  it("GA4 조회 실패 중에는 0명 대신 마지막 정상값을 보여준다", () => {
    const html = renderToStaticMarkup(
      createElement(PlatformRealtimeView, {
        state: "unavailable",
        current: null,
        lastHealthy: { ...realtimeSnapshot, totalWindowActiveUsers: 12 },
      }),
    );

    assert.match(html, /활성 사용자 알 수 없음/);
    assert.match(html, /마지막 정상값 30분 12명/);
    assert.doesNotMatch(html, /GA4 정상/);
  });

  it("GA4 실시간 응답 검증은 앱별 성공·실패 형태를 모두 받아들인다", () => {
    assert.equal(isRealtimeSnapshot(realtimeSnapshot), true);
    assert.equal(
      isRealtimeSnapshot({ ...realtimeSnapshot, apps: [{ ok: false, slug: "x", displayName: "x" }] }),
      false,
    );
    assert.equal(isRealtimeSnapshot({ ...realtimeSnapshot, totalWindowActiveUsers: "3" }), false);
  });

  it("Edge와 DB가 정상일 때 0명 snapshot을 현재값으로 유지한다", async () => {
    const snapshot = await loadAvailablePresenceSnapshot({
      assertEdgeReady: async () => undefined,
      fetchSnapshot: async () => presenceSnapshot,
    });
    assert.equal(snapshot.totalActiveSessions, 0);
  });

  it("개요에서 연결 상태와 비어 있는 capability를 구분한다", () => {
    const html = renderToStaticMarkup(
      createElement(PlatformOverviewStatus, {
        connection: "degraded",
        environment: "sandbox",
        deadLetterCount: 3,
      }),
    );

    assert.match(html, /점검 필요/);
    assert.match(html, /Sandbox 원장/);
    assert.match(html, /3건 · 확인 필요/);
    assert.match(html, /확인된 기능이 없습니다/);
  });

  it("개별 조회가 실패해도 원장 환경을 그리고 실패한 구획을 따로 알린다", () => {
    // 예전에는 감사 기록 조회 실패 하나가 환경 표시까지 지우고
    // "연결 실패"로 보이게 만들었다.
    const html = renderToStaticMarkup(
      createElement(PlatformOverviewStatus, {
        connection: "degraded",
        environment: "production",
        deadLetterCount: 0,
        sectionFailures: [
          {
            section: "operatorRecords",
            label: "운영자 변경 이력",
            error: "운영 기록에 노출할 수 없는 감사 값이 있어요",
          },
        ],
      }),
    );

    assert.match(html, /Production 원장/);
    assert.match(html, /운영자 변경 이력/);
    assert.match(html, /노출할 수 없는 감사 값/);
    assert.doesNotMatch(html, /연결 실패/);
  });

  it("사용자 지표를 활성 정의와 함께 표시한다", () => {
    // 값이 서로의 부분 문자열이 되지 않게 고른다. 12,345와 2,345처럼
    // 겹치면 라벨이 뒤바뀌어도 단순 포함 검사가 통과해 버린다.
    const html = renderToStaticMarkup(
      createElement(PlatformOverviewStatus, {
        connection: "connected",
        environment: "production",
        metrics: {
          totalUsers: 91250,
          hourlyActiveUsers: 58,
          dailyActiveUsers: 431,
          weeklyActiveUsers: 7806,
          activitySource: "session_last_seen",
          measuredAt: "2026-08-07T13:21:28Z",
        },
      }),
    );

    // 라벨과 값을 붙여서 확인한다. 각각 따로 검사하면 세 숫자가
    // 엉뚱한 카드에 들어가도 통과한다.
    const card = (label: string, value: string) =>
      new RegExp(`${label}</div><div[^>]*>${value}</div>`);

    assert.match(html, card("전체 사용자", "91,250"));
    assert.match(html, card("1시간 활성", "58"));
    assert.match(html, card("DAU", "431"));
    assert.match(html, card("WAU", "7,806"));

    // 정의를 안 적으면 GA4 DAU와 숫자가 다른 것이 버그로 읽힌다.
    assert.match(html, /세션 발급/);
    assert.match(html, /RPI Edge의 최근 150초 heartbeat/);
  });

  it("지표 0은 미확인이 아니라 0으로 그린다", () => {
    // 0을 대시로 그리면 "사용자가 없다"와 "집계를 못 읽었다"가
    // 화면에서 같아 보인다.
    const html = renderToStaticMarkup(
      createElement(PlatformOverviewStatus, {
        connection: "connected",
        environment: "production",
        metrics: {
          totalUsers: 0,
          hourlyActiveUsers: 0,
          dailyActiveUsers: 0,
          weeklyActiveUsers: 0,
          activitySource: "session_last_seen",
          measuredAt: "2026-08-07T13:21:28Z",
        },
      }),
    );

    assert.match(html, /전체 사용자<\/div><div[^>]*>0<\/div>/);
    assert.doesNotMatch(html, /전체 사용자<\/div><div[^>]*>—<\/div>/);
  });

  it("제외된 기록이 있으면 목록이 불완전하다고 경고한다", () => {
    // 감사 이력에서 조용한 누락은 잘못된 결론으로 이어진다.
    // 짧아진 목록을 보고 "지급한 적 없다"고 판단하면 안 된다.
    const html = renderToStaticMarkup(
      createElement(PlatformOverviewStatus, {
        connection: "degraded",
        environment: "sandbox",
        hiddenOperatorRecordCount: 2,
        hiddenOrderCount: 5,
      }),
    );

    assert.match(html, /운영자 변경 이력 2건 제외됨/);
    assert.match(html, /최근 주문 5건 제외됨/);
    assert.match(html, /없는 것으로 판단하지 마세요/);
    // 어디서 원인을 찾는지도 알려야 한다. 원장 접근 권한이 없으므로
    // 로그가 유일한 단서다.
    assert.match(html, /invalid_fields/);
  });

  it("제외된 기록이 없으면 경고를 띄우지 않는다", () => {
    // 늘 떠 있는 경고는 아무도 안 본다.
    const html = renderToStaticMarkup(
      createElement(PlatformOverviewStatus, {
        connection: "connected",
        environment: "sandbox",
        hiddenOperatorRecordCount: 0,
        hiddenOrderCount: 0,
      }),
    );

    assert.doesNotMatch(html, /제외됨/);
  });

  it("지표 미지원은 장애가 아니라 배포 대기로 안내한다", () => {
    const html = renderToStaticMarkup(
      createElement(PlatformOverviewStatus, {
        connection: "connected",
        environment: "production",
        metrics: null,
        metricsUnsupported: true,
      }),
    );

    assert.match(html, /플랫폼 배포 후 표시됩니다/);
  });

  it("인증 조회 결과에서 자격증명 원문과 PII 추가 필드를 렌더링하지 않는다", () => {
    const html = renderToStaticMarkup(
      createElement(PlatformAuthUserResult, {
        state: "found",
        user: {
          appId: "sample-app",
          platformUserId: "pu_safe",
          supportCode: "SAFE-CODE",
          isAnonymous: false,
          blocked: null,
          email: "must-not-render@example.com",
          idToken: "must-not-render-id-token",
        } as never,
      }),
    );

    assert.match(html, /pu_safe/);
    assert.match(html, /SAFE-CODE/);
    assert.match(html, /차단 상태 미확인/);
    assert.doesNotMatch(html, /must-not-render/);
  });

  it("IAP 주문 객체에 원문 receipt와 구매 토큰이 섞여도 렌더링하지 않는다", () => {
    const html = renderToStaticMarkup(
      createElement(PlatformIapConsole, {
        environment: "production",
        deadLetterCount: 0,
        orders: [
          {
            orderKey: "order-safe",
            appId: "sample-app",
            platformUserId: "pu_safe",
            entitlementId: "premium",
            market: "app_store",
            productId: "premium.product",
            state: "active",
            purchasedAt: "2026-08-16T17:52:42Z",
            observedAt: "2026-09-02T03:53:53Z",
            receipt: "must-not-render-receipt",
            purchaseToken: "must-not-render-purchase-token",
          },
        ] as never,
        operatorRecords: [
          {
            requestId: "revoke-request-safe",
            grantRequestId: "grant-request-safe",
            kind: "revoke",
            appId: "sample-app",
            platformUserId: "pu_safe",
            entitlementId: "premium",
          },
        ],
      }),
    );

    assert.match(html, /Production 원장/);
    assert.match(html, /order-safe/);
    assert.match(html, /구매 시각/);
    assert.match(html, /2026\. 8\. 17\. 오전 2:52/);
    assert.match(html, /마지막 관찰 시각/);
    assert.match(html, /2026\. 9\. 2\. 오후 12:53/);
    assert.match(html, /같은 주문의 재확인은 새 구매가 아닙니다/);
    assert.match(html, /원 지급 grant-request-safe/);
    assert.doesNotMatch(html, /must-not-render/);
  });

  it("환불 검토 패널은 safe queue 경계와 health count를 설명한다", () => {
    const html = renderToStaticMarkup(
      createElement(PlatformRefundReviewPanel, {
        apps: [{ slug: "lizard-tycoon", displayName: "도마뱀 키우기" }],
        environment: "production",
        pendingCount: 3,
        dueSoonCount: 1,
        failedCount: 2,
      }),
    );
    assert.match(html, /Google Play 환불 검토/);
    assert.match(html, /token·order ID 없이/);
    assert.match(html, /미응답 3/);
    assert.match(html, /1시간 이내 1/);
    assert.match(html, /실패 2/);
    assert.doesNotMatch(html, /pendingRefundToken|ciphertext/);
    assert.doesNotMatch(html, /먼저 확인할 요청이 남아 있어/);
  });

  it("환불 검토 패널은 먼저 확인할 요청이 있으면 새 결정을 받지 않는 이유를 보인다", () => {
    const html = renderToStaticMarkup(
      createElement(PlatformRefundReviewPanel, {
        apps: [{ slug: "lizard-tycoon", displayName: "도마뱀 키우기" }],
        environment: "production",
        recoveryPending: true,
      }),
    );
    assert.match(html, /먼저 확인할 요청이 남아 있어 새 결정을 확정할 수 없습니다/);
  });
});

describe("앱 버전 분포 화면", () => {
  const distribution = {
    appId: "happy-farm",
    displayName: "해피 팜",
    measuredAt: "2026-09-06T12:00:00Z",
    activeTtlSeconds: 150,
    totalSessions: 10,
    unknownSessions: 0,
    versions: [
      {
        appVersion: "1.5.0",
        sessions: 8,
        share: 0.8,
        byPlatform: [{ platform: "android", sessions: 8 }],
        lastSeenAt: "2026-09-06T11:59:30Z",
        firstSeenAt: "2026-09-05T00:00:00Z",
        runtimes: ["godot-native-android"],
      },
      {
        appVersion: "1.4.0",
        sessions: 2,
        share: 0.2,
        byPlatform: [{ platform: "android", sessions: 2 }],
        lastSeenAt: "2026-09-06T11:58:00Z",
        firstSeenAt: "2026-09-01T00:00:00Z",
        runtimes: ["godot-native-android"],
      },
    ],
  };

  it("버전별 세션과 비중, 첫 유입 시각을 함께 보여준다", () => {
    const html = renderToStaticMarkup(
      createElement(PlatformVersionDistributionView, {
        state: "available",
        distributions: [distribution],
      }),
    );

    assert.match(html, /집계 정상/);
    assert.match(html, /해피 팜/);
    assert.match(html, /1\.5\.0/);
    assert.match(html, /80%/);
    assert.match(html, /첫 유입/);
    assert.doesNotMatch(html, /버전 분포 알 수 없음/);
  });

  it("집계를 못 읽을 때 0%로 그리지 않는다", () => {
    const html = renderToStaticMarkup(
      createElement(PlatformVersionDistributionView, {
        state: "unavailable",
        distributions: [],
        error: "RPI Edge가 응답하지 않습니다.",
      }),
    );

    assert.match(html, /버전 분포 알 수 없음/);
    assert.match(html, /RPI Edge가 응답하지 않습니다/);
    assert.doesNotMatch(html, /해피 팜/);
  });

  it("버전 미보고 세션이 많으면 대상 규모를 믿지 말라고 경고한다", () => {
    const html = renderToStaticMarkup(
      createElement(PlatformVersionDistributionView, {
        state: "available",
        distributions: [
          {
            ...distribution,
            totalSessions: 10,
            unknownSessions: 4,
            versions: [
              { ...distribution.versions[0], sessions: 6, share: 0.6 },
              {
                appVersion: "",
                sessions: 4,
                share: 0.4,
                byPlatform: [{ platform: "android", sessions: 4 }],
                lastSeenAt: "2026-09-06T11:59:00Z",
                firstSeenAt: null,
                runtimes: [],
              },
            ],
          },
        ],
      }),
    );

    assert.match(html, /미상/);
    assert.match(html, /보고하지 않은 세션이 40%/);
  });

  it("관측이 없으면 빈 상태를 그린다", () => {
    const html = renderToStaticMarkup(
      createElement(PlatformVersionDistributionView, {
        state: "available",
        distributions: [],
      }),
    );

    assert.match(html, /관측된 빌드가 없습니다/);
  });
});

describe("업데이트 정책 콘솔", () => {
  const policy = {
    appId: "happy-farm",
    platforms: {
      android: {
        blockedVersions: [{ version: "1.4.0", blockedAt: "2026-09-05T00:00:00Z" }],
        recommendOverride: "",
        autoRecommendedVersion: "1.5.0",
        updateUrl: "https://play.google.com/store/apps/details?id=com.a.b",
      },
    },
    observedVersions: [
      { platform: "android", version: "1.4.0", firstSeenAt: "2026-09-01T00:00:00Z" },
      { platform: "android", version: "v1.4.0", firstSeenAt: "2026-09-01T00:00:00Z" },
      { platform: "android", version: "1.5.0", firstSeenAt: "2026-09-04T00:00:00Z" },
      { platform: "ios", version: "2.0.0", firstSeenAt: "2026-09-02T00:00:00Z" },
    ],
  };

  it("서버 정책을 편집 가능한 초안으로 옮긴다", () => {
    const drafts = draftsFromPolicy(policy);
    assert.equal(drafts.android.enabled, true);
    assert.deepEqual(drafts.android.blockedVersions, ["1.4.0"]);
    // 정책 항목이 없는 플랫폼은 꺼진 상태다. 켜지 않으면 아무 일도 안 일어난다.
    assert.equal(drafts.ios.enabled, false);
  });

  // 자동 추종 정책은 blockedVersions가 비고 recommendOverride도 없다.
  // 값으로만 판정하면 꺼진 것으로 보이고, 다른 플랫폼만 고쳐 저장할 때
  // 전체 대체 요청이 그 정책을 지운다.
  it("값이 없어도 configured면 켜진 상태로 본다", () => {
    const drafts = draftsFromPolicy({
      ...policy,
      platforms: {
        ios: {
          configured: true,
          blockedVersions: [],
          autoRecommendedVersion: "2.1.0",
        },
      },
    });
    assert.equal(drafts.ios.enabled, true);
    assert.deepEqual(drafts.ios.blockedVersions, []);
  });

  it("스토어 주소만 있고 정책이 없으면 꺼진 상태다", () => {
    const drafts = draftsFromPolicy({
      ...policy,
      platforms: {
        ios: {
          configured: false,
          blockedVersions: [],
          updateUrl: "https://apps.apple.com/app/id1234567890",
        },
      },
    });
    assert.equal(drafts.ios.enabled, false);
  });

  it("정책이 없으면 두 플랫폼 모두 꺼진 초안을 준다", () => {
    const drafts = draftsFromPolicy(null);
    assert.equal(drafts.android.enabled, false);
    assert.equal(drafts.ios.enabled, false);
  });

  // 자유 입력을 두면 운영자가 손으로 타이핑하고, 그게 사고를 만든다.
  it("관측된 버전만 후보로 주고 중복을 접는다", () => {
    assert.deepEqual(candidateVersions(policy, "android"), ["1.5.0", "1.4.0"]);
    assert.deepEqual(candidateVersions(policy, "ios"), ["2.0.0"]);
  });

  it("영향 범위는 막히는 세션 수와 경고를 함께 보여준다", () => {
    const html = renderToStaticMarkup(
      createElement(BlastRadiusView, {
        radius: {
          totalSessions: 10,
          unknownSessions: 0,
          blockedSessions: 7,
          blockedShare: 0.7,
          byPlatform: [{ platform: "android", sessions: 7 }],
          warnings: [{ code: "large_blast", message: "70%가 즉시 막힙니다." }],
        },
      }),
    );

    assert.match(html, /<strong>7명<\/strong>이 막힙니다/);
    assert.match(html, /android 7/);
    assert.match(html, /70%가 즉시 막힙니다/);
  });
});
