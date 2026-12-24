import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import {
  PlatformAccessError,
  assertAdminAccess,
  requireAppWriteAccess,
  requirePlatformWriteAccess,
} from "@/lib/platform/access";

const DIR = join(process.cwd(), "src/lib/actions");
/** 로그인과 로그아웃만 한다. */
const ALLOWED_OUTSIDE = ["components/AuthButtons.tsx"];

/** 파일의 export async function을 이름별 본문으로 나눈다. */
function actionsOf(file: string): Array<{ name: string; body: string }> {
  const source = readFileSync(join(DIR, file), "utf8");
  const starts = [...source.matchAll(/export async function (\w+)/g)];
  return starts.map((match, index) => ({
    name: match[1]!,
    body: source.slice(match.index, starts[index + 1]?.index),
  }));
}

function bodyOf(file: string, name: string): string {
  const found = actionsOf(file).find((action) => action.name === name);
  assert.ok(found, `${file}에 ${name}이 없다`);
  return found.body;
}

test("조직 전체 동작은 허용된 ADMIN만 수행한다", () => {
  assert.doesNotThrow(() => assertAdminAccess({ role: "ADMIN", allowlisted: true }));
  for (const subject of [
    { role: "ADMIN" as const, allowlisted: false },
    { role: "MAINTAINER" as const, allowlisted: true },
    { role: "VIEWER" as const, allowlisted: true },
  ]) {
    assert.throws(() => assertAdminAccess(subject), PlatformAccessError);
  }
});

test("앱 식별자가 문자열이 아니면 세션과 DB를 보기 전에 거절한다", async () => {
  // 서버 동작의 인자는 실행 시점에 타입이 보장되지 않는다. 조회 조건 객체가 들어오면
  // 권한을 확인한 앱과 실제로 바꾸는 앱이 달라질 수 있다.
  for (const value of [{ in: ["내-앱", "다른-앱"] }, ["내-앱"], null, undefined, 1, ""]) {
    await assert.rejects(requireAppWriteAccess(value as never), PlatformAccessError);
    await assert.rejects(requirePlatformWriteAccess(value as never), PlatformAccessError);
  }
});

test("앱별 동작은 입력값이 아니라 권한을 확인한 앱을 바꾼다", () => {
  assert.match(bodyOf("lifecycle.ts", "transitionApp"), /recordTransition\(\{\s*appId: actor\.appId,/);
  assert.match(bodyOf("lifecycle.ts", "setAppStatus"), /idOrSlug: actor\.appId,/);
  assert.match(bodyOf("app-ops.ts", "dispatchAppOperationAction"), /operationApp\(actor\.appId\)/);
  // 승인은 저장소의 라벨을 바꾸므로 권한도 이슈에 저장된 앱이 아니라 그 저장소의 앱으로 확인한다.
  assert.match(bodyOf("issues.ts", "toggleApproval"), /where: \{ repoFullName: issue\.repoFullName \}/);
  assert.doesNotMatch(bodyOf("issues.ts", "toggleApproval"), /issue\.appId/);
  assert.match(bodyOf("issues.ts", "createPlanningIssue"), /createIssue\(\{\s*repoFullName: app\.repoFullName,/);
});

test("조직 전체 동작은 실행 전에 실행자를 감사 기록에 남긴다", () => {
  for (const [name, action, run] of [
    ["reconcileNow", "sync.reconcile.requested", "reconcileAll("],
    ["seedRegistryAction", "sync.registry-seed.requested", "seedRegistry("],
  ] as const) {
    const body = bodyOf("sync.ts", name);
    const recorded = body.indexOf(`recordRequest(actor.login, "${action}")`);
    assert.ok(recorded !== -1 && recorded < body.indexOf(run), `${name}이 실행 전에 기록하지 않는다`);
  }
});

test("운영 상태를 바꾸는 동작은 변경 전에 현재 권한을 확인한다", () => {
  const cases: Array<[file: string, action: string, access: string, mutation: string]> = [
    ["lifecycle.ts", "transitionApp", "await requireAppWriteAccess(appId)", "recordTransition("],
    ["lifecycle.ts", "setAppStatus", "await requireAppWriteAccess(appId)", "setAppStatusCore("],
    ["issues.ts", "createPlanningIssue", "await requireAppWriteAccess(app.id)", "createIssue("],
    ["issues.ts", "toggleApproval", "await requireAppWriteAccess(app.id)", "toggleApprovalCore("],
    ["issues.ts", "toggleApproval", "await requireAdminAccess()", "toggleApprovalCore("],
    ["app-ops.ts", "dispatchAppOperationAction", "await requireAppWriteAccess(input.appId)", "enqueueAppOperation("],
    ["sync.ts", "reconcileNow", "await requireAdminAccess()", "reconcileAll("],
    ["sync.ts", "seedRegistryAction", "await requireAdminAccess()", "seedRegistry("],
  ];
  for (const [file, action, access, mutation] of cases) {
    const body = bodyOf(file, action);
    const checked = body.indexOf(access);
    const mutated = body.indexOf(mutation);
    assert.ok(mutated !== -1, `${action}이 ${mutation}를 호출하지 않는다`);
    assert.ok(checked !== -1 && checked < mutated, `${action}이 변경 전에 ${access}를 호출하지 않는다`);
  }
});

test("역할을 확인하지 않는 서버 동작은 사유가 등록된 것뿐이다", () => {
  const roleCheck = /\b(?:require\w+Access|humanAdmin)\(/;
  const unchecked = readdirSync(DIR)
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .filter((file) => readFileSync(join(DIR, file), "utf8").startsWith('"use server"'))
    .flatMap((file) => {
      // 권한 확인을 같은 파일의 함수로 묶은 경우도 따라간다.
      const source = readFileSync(join(DIR, file), "utf8");
      const functions = [...source.matchAll(/^(export )?async function (\w+)/gm)].map((match, index, all) => ({
        exported: Boolean(match[1]),
        name: match[2]!,
        body: source.slice(match.index, all[index + 1]?.index),
      }));
      const helpers = functions.filter(({ exported, body }) => !exported && roleCheck.test(body));
      return functions
        .filter(({ exported, body }) =>
          exported && !roleCheck.test(body) && !helpers.some(({ name }) => body.includes(`${name}(`)))
        .map(({ name }) => `${file}:${name}`);
    });
  // 앱별 쓰기는 requireAppWriteAccess, 조직 전체는 requireAdminAccess를 쓴다. 아래에 쓰기 동작을 더하지 않는다.
  assert.deepEqual(unchecked.sort(), [
    // 조회
    "analytics.ts:adRevenueProbe",
    "app-ops.ts:getAppOperationStatusAction",
    "app-ops.ts:listAppOperationRunsAction",
    // 서비스 안쪽의 requireGeneralIssueAccess가 현재 역할, 앱 소유, 작성자를 확인한다.
    "general-issues.ts:confirmGeneralIssue",
    "general-issues.ts:createGeneralIssueDraft",
    "general-issues.ts:discardGeneralIssueDraft",
    "general-issues.ts:editGeneralIssueDraft",
    "general-issues.ts:loadGeneralIssueDraft",
    "general-issues.ts:registerGeneralIssue",
    // 조회
    "release-notes.ts:getReleaseNoteBodyAction",
    "release.ts:listAppTagsAction",
    // 자기 계정의 Slack 연결만 바꾼다. 현재 DB의 허용 여부를 확인한다.
    "slack-link.ts:createSlackLinkCode",
    "slack-link.ts:removeSlackLink",
  ]);
});

test("일반 이슈 동작은 서비스 안쪽에서 현재 역할과 앱 소유를 확인한다", () => {
  const core = readFileSync(join(process.cwd(), "src/lib/core/general-issues.ts"), "utf8");
  const access = readFileSync(join(process.cwd(), "src/lib/core/general-issue-access.ts"), "utf8");
  for (const [name, check] of [
    ["createGeneralIssueDraftCore", "await requireGeneralIssueAccess("],
    ["requireOwnedGeneralIssue", "await requireGeneralIssueAccess("],
    ["editGeneralIssueDraftCore", "await requireOwnedGeneralIssue("],
    ["discardGeneralIssueDraftCore", "await requireOwnedGeneralIssue("],
  ] as const) {
    const start = core.indexOf(`export async function ${name}(`);
    assert.notEqual(start, -1, name);
    assert.ok(core.slice(start).split("\nexport ")[0]!.includes(check), `${name}이 ${check}를 호출하지 않는다`);
  }
  for (const name of ["registerGeneralIssue", "confirmGeneralIssue"]) {
    assert.match(bodyOf("general-issues.ts", name), /await requireOwnedGeneralIssue\(draftId, currentActor\)/);
  }
  assert.match(access, /assertPlatformWriteAccess\(\{ role: user\.role, allowlisted: user\.allowlisted, isAppOwner: app\.owners\.length > 0 \}\)/);
});

test("서버 동작은 src/lib/actions에만 둔다", () => {
  // 위 시험이 이 폴더만 훑으므로, 다른 곳에 서버 동작이 생기면 먼저 여기서 드러나야 한다.
  const outside = readdirSync(join(process.cwd(), "src"), { recursive: true, encoding: "utf8" })
    .filter((path) => /\.tsx?$/.test(path) && !path.endsWith(".test.ts") && !path.startsWith("lib/actions/"))
    .filter((path) => /^\s*["']use server["']/m.test(readFileSync(join(process.cwd(), "src", path), "utf8")));
  assert.deepEqual(outside.sort(), ALLOWED_OUTSIDE);
});
