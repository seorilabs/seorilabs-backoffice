import { propertyIdFromDataset } from "@/lib/ga4/realtime";
import type { Ga4PropertyStreams } from "@/lib/ga4/admin";
import type { AdmobApp } from "./providers/admob";

// 스토어나 GA4에는 자료가 있는데 백오피스 수집 설정에서 빠진 앱을 찾는다(순수).
// 원천 조회와 알림은 호출하는 쪽이 한다.

export interface ConnectionApp {
  slug: string;
  active: boolean;
  firebaseProject: string | null;
  playPackage: string | null;
  iosBundle: string | null;
  /** 지금 수집하는 GA4 데이터셋. */
  ga4Dataset: string | null;
  /** 운영자가 중앙 설정에서 GA4 수집을 껐다. */
  ga4Disabled: boolean;
  appleConnected: boolean;
  /** 연결한 App Store 앱의 숫자 ID. */
  appleAppId: string | null;
  playReportsConnected: boolean;
  /** 수집하는 AdMob 앱 ID. */
  admobAppIds: readonly string[];
  /** 최근 순위 수집이 App Store 공개 페이지를 확인했다. */
  onAppStore: boolean;
}

/** 어느 앱도 수집하지 않는 GA4 속성만 스트림을 조회한다. */
export function unconnectedGa4Properties(propertyIds: readonly string[], apps: readonly ConnectionApp[]): string[] {
  const connected = new Set(apps.flatMap((app) => (app.ga4Dataset ? [propertyIdFromDataset(app.ga4Dataset)] : [])));
  return propertyIds.filter((id) => !connected.has(id));
}

/**
 * 속성의 스트림이 가리키는 운영 앱. 앱 스트림은 패키지·번들로, 웹 스트림은 프로비저닝이 쓰는
 * 주소의 첫 이름으로 맞춘다. 이미 다른 속성을 수집하거나 일부러 끈 앱은 누락이 아니다.
 */
export function appMissingGa4(streams: Ga4PropertyStreams, apps: readonly ConnectionApp[]): ConnectionApp | null {
  return apps.find((app) => {
    if (!app.active || app.ga4Dataset || app.ga4Disabled) return false;
    if (streams.applicationIds.some((id) => id === app.playPackage || id === app.iosBundle)) return true;
    const names = [app.slug, `seorilabs-${app.slug}`, app.firebaseProject];
    return streams.webHosts.some((host) => names.includes(host.split(".")[0]));
  }) ?? null;
}

export function appsMissingAppleAnalytics(apps: readonly ConnectionApp[]): ConnectionApp[] {
  return apps.filter((app) => app.active && app.onAppStore && !app.appleConnected);
}

/**
 * 설치 보고서가 있는데 연결하지 않은 앱. 모든 앱을 관리하는 계정이면 백오피스에 없는 패키지도 누락이고,
 * 다른 계정의 모르는 패키지는 관리하지 않는 앱이라 넘어간다.
 */
export function playReportGaps(packages: readonly string[], managed: boolean, apps: readonly ConnectionApp[]): { app: ConnectionApp | null; packageName: string }[] {
  return packages.map((packageName) => ({ packageName, app: apps.find((one) => one.playPackage === packageName) ?? null }))
    .filter(({ app }) => app ? app.active && !app.playReportsConnected : managed);
}

/** 스토어와 이어진 AdMob 앱 가운데 수집하지 않는 것. 스토어와 잇지 않은 AdMob 앱은 공급자가 대상을 확인해 주지 않는다. */
export function admobGaps(admobApps: readonly AdmobApp[], apps: readonly ConnectionApp[]): { app: ConnectionApp; platform: AdmobApp["platform"]; admobAppId: string }[] {
  return admobApps.flatMap(({ appId, platform, linkedAppInfo }) => {
    const storeId = linkedAppInfo?.appStoreId;
    const app = storeId && apps.find((one) => (platform === "ANDROID" ? one.playPackage : one.appleAppId) === storeId);
    return app && app.active && !app.admobAppIds.includes(appId) ? [{ app, platform, admobAppId: appId }] : [];
  });
}
