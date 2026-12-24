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
    ["issues.ts", "toggleApproval", "await requireAppWriteAccess(appId)", "toggleApprovalCore("],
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

test("로그인만 확인하는 서버 동작은 등록된 조회뿐이다", () => {
  const sessionOnly = readdirSync(DIR)
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .flatMap((file) =>
      actionsOf(file)
        .filter(({ body }) => body.includes("requireSession()") && !/require\w+Access\(/.test(body))
        .map(({ name }) => name),
    );
  // 쓰기 동작을 여기에 더하지 않는다. 앱별 쓰기는 requireAppWriteAccess, 조직 전체는 requireAdminAccess를 쓴다.
  assert.deepEqual(sessionOnly.sort(), [
    "adRevenueProbe",
    "getAppOperationStatusAction",
    "getReleaseNoteBodyAction",
    "listAppOperationRunsAction",
    "listAppTagsAction",
  ]);
});
