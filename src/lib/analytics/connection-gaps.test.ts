import assert from "node:assert/strict";
import test from "node:test";
import { admobGaps, appMissingGa4, appsMissingAppleAnalytics, playReportGaps, unconnectedGa4Properties, type ConnectionApp } from "./connection-gaps";

const app = (slug: string, over: Partial<ConnectionApp> = {}): ConnectionApp => ({ slug, active: true, firebaseProject: null, playPackage: null, iosBundle: null,
  ga4Dataset: null, ga4Disabled: false, appleConnected: false, appleAppId: null, playReportsConnected: false, admobAppIds: [], onAppStore: false, ...over });
const streams = (over: { applicationIds?: string[]; webHosts?: string[] }) => ({ propertyId: "1", applicationIds: [], webHosts: [], ...over });

test("이미 수집하는 속성은 다시 조회하지 않는다", () => {
  assert.deepEqual(unconnectedGa4Properties(["10", "20"], [app("a", { ga4Dataset: "analytics_10" }), app("b")]), ["20"]);
});

test("앱 스트림은 패키지나 번들로, 웹 스트림은 주소의 첫 이름으로 앱을 찾는다", () => {
  const apps = [app("slot", { playPackage: "com.seorilabs.slotdefense" }), app("bake", { iosBundle: "com.seorilabs.bakehand" }), app("malang"), app("merge", { firebaseProject: "merge-seori" })];
  assert.equal(appMissingGa4(streams({ applicationIds: ["com.seorilabs.slotdefense"] }), apps)?.slug, "slot");
  assert.equal(appMissingGa4(streams({ applicationIds: ["com.seorilabs.other", "com.seorilabs.bakehand"] }), apps)?.slug, "bake");
  assert.equal(appMissingGa4(streams({ webHosts: ["seorilabs-malang.seorilabs.com"] }), apps)?.slug, "malang");
  assert.equal(appMissingGa4(streams({ webHosts: ["merge-seori.seorilabs.com"] }), apps)?.slug, "merge");
  assert.equal(appMissingGa4(streams({ webHosts: ["www.seorilabs.com"], applicationIds: ["com.seorilabs.slotdefense.debug"] }), apps), null);
});

test("운영 중지, 이미 연결, 일부러 끈 앱은 GA4 누락이 아니다", () => {
  for (const over of [{ active: false }, { ga4Dataset: "analytics_9" }, { ga4Disabled: true }]) {
    assert.equal(appMissingGa4(streams({ webHosts: ["slot.seorilabs.com"] }), [app("slot", over)]), null, JSON.stringify(over));
  }
});

test("App Store 공개가 확인된 운영 앱만 분석 연결을 요구한다", () => {
  const apps = [app("missing", { onAppStore: true }), app("connected", { onAppStore: true, appleConnected: true }), app("private"), app("paused", { onAppStore: true, active: false })];
  assert.deepEqual(appsMissingAppleAnalytics(apps).map((row) => row.slug), ["missing"]);
});

test("설치 보고서가 있는 운영 앱에 연결이 없으면 알리고, 모르는 패키지는 모두 관리하는 계정에서만 알린다", () => {
  const apps = [app("missing", { playPackage: "com.qa.missing" }), app("connected", { playPackage: "com.qa.connected", playReportsConnected: true }), app("paused", { playPackage: "com.qa.paused", active: false })];
  const packages = ["com.qa.missing", "com.qa.connected", "com.qa.paused", "com.qa.unknown"];
  assert.deepEqual(playReportGaps(packages, false, apps).map((gap) => [gap.app?.slug, gap.packageName]), [["missing", "com.qa.missing"]]);
  assert.deepEqual(playReportGaps(packages, true, apps).map((gap) => [gap.app?.slug, gap.packageName]), [["missing", "com.qa.missing"], [undefined, "com.qa.unknown"]]);
});

test("AdMob 앱은 Android 패키지와 App Store 숫자 ID로 맞추고 플랫폼마다 따로 확인한다", () => {
  const game = app("game", { playPackage: "com.qa.game", iosBundle: "com.qa.game", appleAppId: "123", admobAppIds: ["android-1"] });
  const listed = [
    { appId: "android-1", platform: "ANDROID" as const, linkedAppInfo: { appStoreId: "com.qa.game" } },
    { appId: "ios-1", platform: "IOS" as const, linkedAppInfo: { appStoreId: "123" } },
    { appId: "ios-2", platform: "IOS" as const, linkedAppInfo: { appStoreId: "999" } },
    { appId: "draft", platform: "ANDROID" as const },
  ];
  assert.deepEqual(admobGaps(listed, [game]).map((gap) => [gap.app.slug, gap.platform, gap.admobAppId]), [["game", "IOS", "ios-1"]]);
  assert.deepEqual(admobGaps(listed, [{ ...game, active: false }]), []);
});
