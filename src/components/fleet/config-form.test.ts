import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import {
  draftFromPayload,
  emptyConfigDraft,
  payloadFromDraft,
} from "@/components/fleet/config-form";
import { configRevisionPayloadSchema } from "@/lib/control-plane/contracts";

const fullPayload = {
  schemaVersion: 1,
  markets: [
    { market: "google-play", enabled: true, locales: ["ko", "en-US"], releaseChannel: "internal" },
    { market: "app-store", enabled: false, locales: ["ko"] },
  ],
  localizations: [
    {
      market: "google-play",
      locale: "ko",
      displayName: "행복 농장",
      subtitle: "느긋한 농장 경영",
      description: "설명",
      keywords: ["농장", "힐링"],
    },
    { locale: "en-US", displayName: "Happy Farm" },
  ],
  assets: [
    {
      market: "google-play",
      kind: "icon",
      locale: "ko",
      objectKey: "assets/icon.png",
      checksum: "a".repeat(64),
    },
    { kind: "screenshot", objectKey: "assets/shot-1.png", checksum: "b".repeat(64) },
  ],
  build: {
    workflowBundleSha: "c".repeat(40),
    workflowBundleDigest: `sha256:${"d".repeat(64)}`,
    dependencyAuditException: {
      schemaVersion: 1,
      repositoryId: "1250442131",
      fullName: "seorilabs/happy-farm",
      bindings: [
        {
          actionClass: "STATIC_CHECK",
          sourceSha: "3d8c7f96eb6bb9ef47b3d5485cb5faf1408373a2",
          lockfileSha256: "sha256:bb7c039ab9bb3b0deb3755e124a2f248f44b09c984cc12e1a5450686e18bd3c5",
        },
        {
          actionClass: "ANDROID_BUILD_ONLY",
          sourceSha: "376c31350558c3ac4ed88907c4a35b0e443b5cd7",
          lockfileSha256: "sha256:bb0676484da96a39896ceefa3f74b047eab4705dc3f81c87a31ffb88fdd0b1a8",
        },
      ],
      expiresAt: "2026-09-13T00:00:00Z",
      reason: "공식 패치 대기 중인 build-time dependency advisory 3건",
      advisories: [
        { ghsa: "GHSA-2p57-rm9w-gvfp", module: "ip", severity: "high", versions: ["1.1.9"] },
        { ghsa: "GHSA-5p2g-fcmc-qvqq", module: "image-size", severity: "high", versions: ["0.6.3", "1.2.1"] },
        { ghsa: "GHSA-w3rx-r6r6-pgpr", module: "image-size", severity: "high", versions: ["0.6.3", "1.2.1"] },
      ],
    },
    platformVersion: "1.4.0",
    minSdk: 24,
    targetSdk: 35,
  },
  support: {
    supportUrl: "https://seorilabs.dev/support",
    privacyPolicyUrl: "https://seorilabs.dev/privacy",
  },
  ads: {
    provider: "admob",
    publisherId: "pub-1234567890123456",
    catalogLogicalId: "app/happy-farm/admob/public-identifiers",
    platforms: [
      {
        platform: "android",
        applicationId: "dev.seorilabs.happyfarm",
        admobAppId: "ca-app-pub-1234567890123456~1234567890",
        placements: [
          { key: "rewarded_hint", format: "rewarded", adUnitId: "ca-app-pub-1234567890123456/1234567890" },
        ],
      },
      {
        platform: "ios",
        applicationId: "dev.seorilabs.happyfarm.ios",
        admobAppId: "ca-app-pub-1234567890123456~0987654321",
        placements: [
          { key: "interstitial_break", format: "interstitial", adUnitId: "ca-app-pub-1234567890123456/0987654321" },
        ],
      },
    ],
  },
  projectBlueprint: {
    schemaVersion: 2,
    organizationId: "123456789012",
    folderId: "987654321098",
    billingAccountId: "0A1B2C-3D4E5F-607182",
    project: { projectId: "seorilabs-happy-farm", projectNumber: "112233445566", region: "asia-northeast3" },
    apis: ["firestore.googleapis.com", "identitytoolkit.googleapis.com"],
    iam: [
      {
        role: "roles/datastore.user",
        logicalPrincipalId: "app/happy-farm/runtime",
        publicIdentity: "runtime@seorilabs-happy-farm.iam.gserviceaccount.com",
      },
    ],
    budget: { currencyCode: "KRW", monthlyAmount: 50000, alertThresholds: [0.5, 0.9] },
    firebase: {
      authProviders: ["anonymous", "google.com"],
      appCheck: {
        managementMode: "ENFORCE",
        registrations: [
          { platform: "ANDROID", publicAppId: "1:1:android:1", status: "REGISTERED", provider: "PLAY_INTEGRITY" },
          { platform: "WEB", publicAppId: "1:1:web:1", status: "REGISTERED", provider: "RECAPTCHA_V3" },
        ],
        apiEnforcement: [
          { api: "AUTHENTICATION", state: "ENFORCED" },
          { api: "FIRESTORE", state: "ENFORCED" },
        ],
      },
      firestoreRulesChecksum: "d".repeat(64),
      firestoreIndexesChecksum: "e".repeat(64),
      storageRulesChecksum: "f".repeat(64),
      functions: { region: "asia-northeast3", runtime: "nodejs22" },
      apps: [
        { platform: "ANDROID", publicAppId: "1:1:android:1", packageId: "dev.seorilabs.happyfarm" },
        { platform: "WEB", publicAppId: "1:1:web:1" },
      ],
    },
    analytics: {
      ga4PropertyId: "445566778899",
      bigQueryProjectId: "seorilabs-happy-farm",
      datasetId: "analytics_445566778899",
      location: "US",
    },
    workspace: {
      groups: [{ email: "fleet@seorilabs.dev", role: "OPERATOR" }],
      domainWideDelegation: [
        { publicClientId: "102030405060", scopes: ["https://www.googleapis.com/auth/drive.readonly"] },
      ],
    },
    provisioners: {
      gcp: "shared/gcp/provisioner-session",
      firebase: "shared/gcp/firebase-automation",
      workspace: "shared/gcp/workspace-admin",
    },
  },
  complianceDrafts: [
    { market: "google-play", declaration: "data-safety", state: "DRAFT", draft: "수집 없음", evidenceRef: "docs/privacy.md" },
    { market: "app-store", declaration: "export-compliance", state: "DRAFT", draft: false },
    {
      market: "apps-in-toss",
      declaration: "content-rating",
      state: "DRAFT",
      draft: { rating: "ALL", violence: false, questions: 12, note: null },
    },
  ],
};

test("모니터링 설정은 끝난 공지 항목이 있어도 읽고, 새로 저장하면 그 항목만 빠진다", () => {
  const monitoring = { enabled: true, keywords: ["매일 게임"], countries: ["kr"], competitorAppIds: ["990002"], checkSupportLinks: true };
  const legacy = { schemaVersion: 1, markets: [], monitoring: { ...monitoring, officialFeeds: ["apple-news", "toss-developers"] } };
  assert.deepEqual(configRevisionPayloadSchema.parse(legacy), legacy, "저장된 설정의 값과 해시를 바꾸지 않는다");
  const saved = payloadFromDraft(draftFromPayload(legacy));
  assert.deepEqual(saved, { schemaVersion: 1, markets: [], monitoring });
  assert.deepEqual(configRevisionPayloadSchema.parse(saved), saved);
});

test("설정을 다시 저장해도 스토어·모니터링 검색어의 내부 공백은 그대로다", () => {
  const payload = { schemaVersion: 1, markets: [],
    localizations: [{ market: "app-store", locale: "en-US", keywords: ["idle  game", "daily puzzle"] }],
    monitoring: { enabled: true, keywords: ["baseline keyword", "매일 게임"], countries: ["kr", "us"], competitorAppIds: [], checkSupportLinks: false } };
  const saved = payloadFromDraft(draftFromPayload(payload)) as typeof payload;
  assert.deepEqual(saved.monitoring.keywords, payload.monitoring.keywords);
  assert.deepEqual(saved.localizations[0].keywords, payload.localizations[0].keywords);
  assert.equal(configRevisionPayloadSchema.safeParse(saved).success, true);
});

test("검색어는 쉼표·줄바꿈으로 나누고 국가 등 기존 목록의 공백 구분은 유지한다", () => {
  const draft = emptyConfigDraft();
  draft.monitoring = { ...draft.monitoring, declared: true, enabled: true, keywords: " updated keyword, 매일 게임\r\n new  keyword \n\n", countries: "kr us, jp" };
  const saved = payloadFromDraft(draft) as { monitoring: { keywords: string[]; countries: string[] } };
  assert.deepEqual(saved.monitoring.keywords, ["updated keyword", "매일 게임", "new  keyword"]);
  assert.deepEqual(saved.monitoring.countries, ["kr", "us", "jp"]);
});

test("구조화 폼 draft는 strict 계약 payload를 손실 없이 왕복한다", () => {
  const parsed = configRevisionPayloadSchema.parse(fullPayload);
  const roundTripped = payloadFromDraft(draftFromPayload(parsed));
  assert.deepEqual(configRevisionPayloadSchema.parse(roundTripped), parsed);
});

test("record compliance draft의 빈 값은 null로 저장한다", () => {
  const draft = draftFromPayload(fullPayload);
  const row = draft.complianceDrafts[2];
  assert.equal(row.valueKind, "record");
  assert.match(row.record, /^rating=ALL\nviolence=false\nquestions=12\nnote=$/);
  const payload = payloadFromDraft(draft) as { complianceDrafts: Array<{ draft: Record<string, unknown> }> };
  assert.equal(payload.complianceDrafts[2].draft.note, null);
});

test("빈 draft도 서버 validator가 읽는 최소 payload를 만든다", () => {
  const payload = payloadFromDraft(emptyConfigDraft());
  assert.deepEqual(payload, { schemaVersion: 1, markets: [] });
  assert.equal(configRevisionPayloadSchema.safeParse(payload).success, true);
});
test("보고 소스 연결은 다른 설정 편집에서도 보존되고 UI에서 개별 중지할 수 있다", () => {
  const input = { schemaVersion: 1, markets: [], analyticsSources: [{ id: "apple", source: "apple-analytics", enabled: true, accountId: "11111111-1111-1111-1111-111111111111", resourceId: "123456789", credentialId: "shared/apple/app-store-connect-uploader", timeZone: "UTC" }] };
  const draft = draftFromPayload(configRevisionPayloadSchema.parse(input));
  assert.deepEqual(payloadFromDraft(draft), input);
  draft.analyticsSources[0].enabled = false;
  assert.equal(configRevisionPayloadSchema.parse(payloadFromDraft(draft)).analyticsSources?.[0].enabled, false);
});

test("ProjectBlueprint 선언을 끄면 payload에서 통째로 빠진다", () => {
  const draft = draftFromPayload(fullPayload);
  assert.equal(draft.blueprint.declared, true);
  const without = payloadFromDraft({ ...draft, blueprint: { ...draft.blueprint, declared: false } });
  assert.equal("projectBlueprint" in without, false);
  assert.equal(configRevisionPayloadSchema.safeParse(without).success, true);
});

test("AdMob 공개 식별자 선언을 끄면 payload에서 통째로 빠진다", () => {
  const draft = draftFromPayload(fullPayload);
  assert.equal(draft.ads.declared, true);
  const without = payloadFromDraft({ ...draft, ads: { ...draft.ads, declared: false } });
  assert.equal("ads" in without, false);
  assert.equal(configRevisionPayloadSchema.safeParse(without).success, true);
});

test("폴더가 없는 조직 직속 프로젝트는 folderId를 payload에 만들지 않는다", () => {
  const draft = draftFromPayload(fullPayload);
  const payload = payloadFromDraft({
    ...draft,
    blueprint: { ...draft.blueprint, folderId: "" },
  }) as { projectBlueprint: Record<string, unknown> };
  assert.equal("folderId" in payload.projectBlueprint, false);
  assert.equal(configRevisionPayloadSchema.safeParse(payload).success, true);
});

test("편집기는 raw JSON escape hatch와 클라이언트 이중 validator를 두지 않는다", () => {
  const editor = readFileSync(join(process.cwd(), "src/components/fleet/FleetConfigEditor.tsx"), "utf8");
  // 서버 action에 넘길 직렬화 한 번을 빼면 사용자가 JSON을 직접 입력하는 경로가 없다.
  assert.equal(editor.includes("JSON.parse"), false);
  assert.match(editor, /payloadFromDraft\(draft\)/);
  assert.doesNotMatch(editor, /from "zod"|control-plane\/contracts/);

  const form = readFileSync(join(process.cwd(), "src/components/fleet/config-form.ts"), "utf8");
  assert.doesNotMatch(form, /from "zod"|control-plane\/contracts/);
  // 비밀값 입력 필드를 만들지 않는다.
  assert.doesNotMatch(editor, /type="password"|apiKey|clientSecret|privateKey|accessToken/i);
});

test("StoreAsset UI는 수동 object key 입력 대신 중앙 upload와 readback receipt를 사용한다", () => {
  const editor = readFileSync(join(process.cwd(), "src/components/fleet/FleetConfigEditor.tsx"), "utf8");
  assert.match(editor, /type="file"/);
  assert.match(editor, /accept="image\/png,image\/jpeg"/);
  assert.match(editor, /\/api\/platform\/apps\/\$\{encodeURIComponent\(appId\)\}\/store-assets/);
  assert.match(editor, /"Idempotency-Key": `ui-store-asset:/);
  assert.match(editor, /objectKey: string; checksum: string/);
  assert.match(editor, /저장된 파일이 원본과 일치하는지 확인했습니다/);
  assert.match(editor, /파일 확인값/);
  assert.match(editor, /저장된 파일을 다시 읽어 확인한 SHA-256/);
  assert.doesNotMatch(editor, /<TextField\s+label="objectKey"/);
  assert.doesNotMatch(editor, /<TextField\s+label="checksum"/);
});

test("AdMob UI는 공개 식별자만 구조화 입력하고 서버 공용 validator로 보낸다", () => {
  const editor = readFileSync(join(process.cwd(), "src/components/fleet/FleetConfigEditor.tsx"), "utf8");
  assert.match(editor, /title="광고 설정"/);
  assert.match(editor, /label="Publisher ID"/);
  assert.match(editor, /label="AdMob App ID"/);
  assert.match(editor, /label="광고 단위 ID"/);
  assert.match(editor, /Catalog logical ID/);
  assert.doesNotMatch(editor, /AdMob.*(?:token|secret|OAuth)|type="password"/i);
});
