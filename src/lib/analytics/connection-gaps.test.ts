import assert from "node:assert/strict";
import test from "node:test";
import { AIT_LISTINGS } from "./ait-apps";
import { appMissingGa4, appsMissingAppleAnalytics, miniAppsMissingFromListings, unconnectedGa4Properties, type ConnectionApp } from "./connection-gaps";
import { listingLaunchDays } from "./console-sync/listing-check";

const app = (slug: string, over: Partial<ConnectionApp> = {}): ConnectionApp => ({ slug, active: true, firebaseProject: null, playPackage: null, iosBundle: null,
  ga4Dataset: null, ga4Disabled: false, appleConnected: false, onAppStore: false, ...over });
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

test("운영 중인 미니앱만 수집 목록과 대조하고 제외한 앱은 알리지 않는다", () => {
  const mini = (miniAppId: number, live = true) => ({ miniAppId, title: "앱", live, firstReleaseDay: "2026-11-22" });
  assert.deepEqual(miniAppsMissingFromListings([mini(AIT_LISTINGS[0].miniAppId), mini(36976), mini(999001), mini(999002, false)]).map((row) => row.miniAppId), [999001]);
});

test("첫 출시일은 수집 목록에 있고 콘솔이 날짜를 준 앱만 돌려준다", () => {
  const jangi = { miniAppId: 101985, title: "한 수 장기", live: true, firstReleaseDay: "2026-11-22" };
  assert.deepEqual(listingLaunchDays([jangi, { ...jangi, miniAppId: 999001 }, { ...jangi, miniAppId: 95907, firstReleaseDay: null }]), { "jangi#101985": "2026-11-22" });
});
