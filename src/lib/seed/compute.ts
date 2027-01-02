import crypto from "node:crypto";
import { deriveMarketTargets } from "./market-targets";
import type { AppType, AppEngine } from "@prisma/client";
import type { Octokit } from "octokit";
import {
  APP_OPS_MANIFEST_PATH,
  parseAppOpsManifestText,
  type AppOpsManifest,
} from "@/lib/app-ops/manifest";

// seedRepo 의 순수 계산부: octokit read → deriveMarketTargets → configHash → 시드 데이터.
// prisma/env 등 부작용 의존을 두지 않고 octokit 만 주입받으므로,
// 가짜 octokit 으로 "워크플로우 존재 판정 → marketTargets → configHash" 통합 경로를 회귀 테스트할 수 있다.
// (DB upsert 는 registry.ts 의 seedRepo 가 이 결과를 받아서 수행한다.)

export type Octo = Octokit;

// 파서가 같은 원본 config에서 다른 시드 값을 산출하게 되면 반드시 올린다.
// configHash가 바뀌어 운영 레지스트리의 기존 레코드도 재시드된다.
const SEED_VERSION = 6;

interface PlayConfig {
  packageName?: string;
  appType?: string;
  storeListing?: { appName?: unknown };
}
interface AppStoreIdentity {
  bundleId?: string;
  appleTeamId?: string;
  sku?: string;
  appType?: string;
}
interface AppStoreConfig extends AppStoreIdentity {
  app?: AppStoreIdentity;
  name?: unknown;
  storeListing?: { appName?: unknown; name?: unknown };
}
interface FirebaseRc {
  projects?: { default?: string };
}

export interface RepoLite {
  name: string;
  full_name: string;
  id: number;
  private: boolean;
  defaultBranch: string;
  description?: string | null;
}

function githubStatus(error: unknown): number | undefined {
  return (error as { status?: number } | null)?.status;
}

function pickAppName(appName: unknown): string | null {
  if (typeof appName === "string") return appName;
  if (appName && typeof appName === "object") {
    const o = appName as Record<string, string>;
    return o["ko-KR"] ?? o["en-US"] ?? Object.values(o)[0] ?? null;
  }
  return null;
}

function containsHangul(value: string | null): value is string {
  return Boolean(value && /[가-힣]/.test(value));
}

function projectName(project: string | null): string | null {
  return project?.match(/^\s*config\/name\s*=\s*"([^"]+)"/m)?.[1]?.trim() ?? null;
}

function descriptionDisplayName(description: string | null | undefined): string | null {
  const text = description?.trim();
  if (!text) return null;
  const parenthesized = text.match(/^[A-Za-z0-9 ]+\(([가-힣][^)]+)\)/)?.[1];
  if (parenthesized) return parenthesized.trim();
  const prefix = text.split(/\s+(?:—|–|-)\s+/)[0]?.trim();
  if (containsHangul(prefix) && prefix.length <= 30) return prefix;
  if (containsHangul(text) && text.length <= 24) return text;
  return null;
}

// 스토어 상품명과 분리된 Backoffice 운영 표시명. slug/repo identity는 바꾸지 않는다.
const BACKOFFICE_DISPLAY_NAME_OVERRIDES: Readonly<Record<string, string>> = {
  "slotmachine-game": "루시드 슬롯머신",
  "trait-test-hub": "성향 테스트",
};

// 시드가 prisma 에 upsert 하는 앱 레코드(create 페이로드). configHash/marketTargets 포함.
export interface AppSeedData {
  slug: string;
  displayName: string;
  repoFullName: string;
  repoId: bigint;
  type: AppType;
  engine: AppEngine;
  isPublicRepo: boolean;
  firebaseProject: string | null;
  playPackage: string | null;
  iosBundle: string | null;
  appleTeamId: string | null;
  iosSku: string | null;
  aitAppName: string | null;
  marketTargets: string[];
  opsManifest: AppOpsManifest | null;
  opsManifestError: string | null;
  configHash: string;
  configSyncedAt: Date;
}

// octokit read 결과로부터 시드 데이터를 계산한다. null = 시드 대상 아님(skip).
// R4: Godot 레포는 config 경로가 다르고 .example.json 만 있을 수 있음 → 미설정(null + UI "확정 필요").
export async function computeRepoSeed(
  octokit: Octo,
  org: string,
  repo: RepoLite,
): Promise<AppSeedData | null> {
  const name = repo.name;
  const identity = { owner: org, repo: name };
  const commit = await octokit.rest.repos.getCommit({
    ...identity,
    ref: repo.defaultBranch,
    per_page: 1,
  }).catch((error: unknown) => {
    if (githubStatus(error) === 409) return null; // 빈 Git 저장소
    throw error;
  });
  if (!commit) return null;
  const ref = commit.data.sha;
  const treeSha = commit.data.commit.tree.sha;
  const { data: tree } = await octokit.rest.git.getTree({
    ...identity,
    tree_sha: treeSha,
    recursive: "1",
  });
  if (tree.sha !== treeSha) throw new Error("REPOSITORY_TREE_MISMATCH");

  // 잘린 목록에서 확인되지 않은 경로만 같은 커밋에 직접 조회한다.
  const paths = new Map(tree.tree.map((entry) => [entry.path, entry.type]));
  async function getContent(path: string) {
    try {
      return (await octokit.rest.repos.getContent({ ...identity, path, ref })).data;
    } catch (error) {
      if (tree.truncated && !paths.has(path) && githubStatus(error) === 404) return null;
      throw error;
    }
  }

  async function getText(path: string): Promise<string | null> {
    const type = paths.get(path);
    if (type !== "blob" && (paths.has(path) || !tree.truncated)) return null;
    const data = await getContent(path);
    if (!data || Array.isArray(data) || data.type !== "file" || !("content" in data) || !data.content) return null;
    return Buffer.from(data.content, "base64").toString("utf8");
  }

  async function getJson<T>(path: string): Promise<T | null> {
    const text = await getText(path);
    if (!text) return null;
    try {
      return JSON.parse(text) as T;
    } catch {
      return null;
    }
  }

  async function pathExists(path: string): Promise<boolean> {
    return paths.has(path) || (tree.truncated && (await getContent(path)) !== null);
  }

  const godotProject =
    (await getText("project.godot")) ??
    (await getText("godot/project.godot")) ??
    (await getText("game/project.godot"));
  const isGodot = godotProject != null;
  const hasPackageJson = isGodot || (await pathExists("package.json")) || (await pathExists("app/package.json"));
  if (!hasPackageJson) return null;

  const engine: AppEngine = isGodot ? "GODOT" : "RN";
  const play = await getJson<PlayConfig>("play-store/google-play.config.json");
  const appStoreConfigPath = "app-store/app-store.config.json";
  const appStore = await getJson<AppStoreConfig>(appStoreConfigPath);
  // 기존 최상위 필드를 우선하고 최신 Godot의 중첩 app 필드를 지원한다.
  const appStoreBundleId = appStore?.bundleId ?? appStore?.app?.bundleId;
  const appStoreAppleTeamId = appStore?.appleTeamId ?? appStore?.app?.appleTeamId;
  const appStoreSku = appStore?.sku ?? appStore?.app?.sku;
  const appStoreType = appStore?.appType ?? appStore?.app?.appType;
  const firebaserc = await getJson<FirebaseRc>(".firebaserc");

  // 실제 앱인토스 설정을 우선하고 루트 및 RN의 Granite 레이아웃을 지원한다.
  const aitReal = await getJson<{ appName?: unknown; title?: unknown }>("apps-in-toss/apps-in-toss.config.json");
  const graniteText = aitReal ? null : (await getText("granite.config.ts")) ?? (await getText("apps/ait/granite.config.ts"));
  const graniteAppName = graniteText?.match(/appName\s*:\s*["'`]([^"'`]+)["'`]/)?.[1] ?? null;
  const aitAppName = aitReal ? pickAppName(aitReal.appName) : graniteAppName;
  const aitTitle = aitReal ? pickAppName(aitReal.title) : null;

  const hasWeb = await pathExists("web");
  const opsManifestText = await getText(APP_OPS_MANIFEST_PATH);
  const { manifest: opsManifest, error: opsManifestError } = parseAppOpsManifestText(opsManifestText);

  // GitHub 마켓은 기본 브랜치 표준 caller를, Xcode Cloud는 설정과 스크립트 존재를 확인한다.
  const hasPlayWorkflow = await pathExists(".github/workflows/deploy-google-play.yml");
  const hasAppStoreWorkflow = await pathExists(".github/workflows/deploy-app-store.yml");
  const hasAppStoreConfig = await pathExists(appStoreConfigPath);
  const hasXcodeCloudScripts =
    (await pathExists("xcode-cloud/ci_scripts")) || (await pathExists("apps/mobile/ios/ci_scripts"));
  const hasAitWorkflow = await pathExists(".github/workflows/deploy-apps-in-toss.yml");

  // 파생은 순수 함수(deriveMarketTargets)로 위임 → 단위 테스트 가능.
  // marketTargets 는 아래 워크플로우 존재 신호(+hasWeb)의 결정적 파생이다.
  const marketTargets = deriveMarketTargets({
    hasPlayWorkflow,
    hasAppStoreConfig,
    hasXcodeCloudScripts,
    hasAppStoreWorkflow,
    hasAitWorkflow,
    hasWeb,
  });

  const appType = play?.appType ?? appStoreType;
  const type: AppType =
    engine === "GODOT" || appType?.toLowerCase() === "game" ? "GAME" : "APP";

  const playName = pickAppName(play?.storeListing?.appName);
  const appStoreName = pickAppName(
    appStore?.storeListing?.appName ?? appStore?.storeListing?.name ?? appStore?.name,
  );
  const godotName = projectName(godotProject);
  const descriptionName = descriptionDisplayName(repo.description);
  const koreanName = [
    playName,
    appStoreName,
    godotName,
    descriptionName,
    aitTitle,
    aitAppName,
  ].find(containsHangul);
  const displayName =
    BACKOFFICE_DISPLAY_NAME_OVERRIDES[name] ??
    koreanName ??
    playName ??
    appStoreName ??
    godotName ??
    aitTitle ??
    aitAppName ??
    name
      .split("-")
      .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
      .join(" ");

  // configHash 는 marketTargets 를 결정하는 워크플로우 존재 신호(hasPlay/AppStore/AitWorkflow + hasWeb)를
  // 단일 소스로 포함한다. marketTargets 는 이 신호들의 결정적 파생(deriveMarketTargets)이므로 해시 입력에
  // 중복으로 넣지 않는다 — 신호만 넣어도 workflow 가 추가/삭제되면 반드시 hash 가 바뀌어 재시드가 강제되고,
  // 동일 hash 로 인한 stale skip(= marketTargets 미갱신)이 발생하지 않는다.
  // (신호와 타겟을 둘 다 넣으면 향후 둘의 의미가 갈릴 때 한쪽 누락이 hash 에 반영되지 않는 잠재 회귀가 남는다.)
  const configHash = crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        play,
        appStore,
        firebaserc,
        aitAppName,
        hasPlayWorkflow,
        hasAppStoreConfig,
        hasXcodeCloudScripts,
        hasAppStoreWorkflow,
        hasAitWorkflow,
        hasWeb,
        opsManifestText,
        type,
        engine,
        displayName,
        seedVersion: SEED_VERSION,
      }),
    )
    .digest("hex");

  return {
    slug: name,
    displayName,
    repoFullName: repo.full_name,
    repoId: BigInt(repo.id),
    type,
    engine,
    isPublicRepo: !repo.private,
    firebaseProject: firebaserc?.projects?.default ?? null,
    playPackage: play?.packageName ?? null,
    iosBundle: appStoreBundleId ?? null,
    appleTeamId: appStoreAppleTeamId ?? null,
    iosSku: appStoreSku ?? null,
    aitAppName,
    marketTargets,
    opsManifest,
    opsManifestError,
    configHash,
    configSyncedAt: new Date(),
  };
}

/**
 * 스토어 설정 파일이 없는 저장소의 식별자는 저장소 탐지가 빌드 파일에서 읽어 채운다.
 * 이 목록 갱신이 값을 못 찾았다고 지우면 지표 연결이 끊기므로, 찾은 값만 쓴다.
 */
export function discoveredIdentity(seed: Pick<AppSeedData, "playPackage" | "iosBundle" | "aitAppName">) {
  return {
    playPackage: seed.playPackage ?? undefined,
    iosBundle: seed.iosBundle ?? undefined,
    aitAppName: seed.aitAppName ?? undefined,
  };
}
