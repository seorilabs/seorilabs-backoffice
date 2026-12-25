import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { accessDeniedReason } from "@/lib/page-access";
import { PlatformAccessError } from "@/lib/platform/access";
import { SupervisorError } from "@/lib/supervisor/contracts";

test("권한 거절은 사유로 바꾸고 다른 오류는 숨기지 않는다", async () => {
  const denied = (error: Error) => accessDeniedReason(async () => { throw error; });
  assert.equal(await accessDeniedReason(async () => ({ role: "ADMIN" })), null);
  // 앱이 등록에서 빠진 경우도 같은 오류라, 권한이 없다고 뭉뚱그리지 않고 사유를 그대로 전한다.
  assert.equal(await denied(new PlatformAccessError("연결된 앱을 찾을 수 없습니다.")), "연결된 앱을 찾을 수 없습니다.");
  assert.equal(await denied(new SupervisorError("SUPERVISOR_OWNER_REQUIRED", 403)), "이 화면을 볼 권한이 없습니다.");
  await assert.rejects(denied(new SupervisorError("STATE_CONFLICT", 409)), SupervisorError);
  await assert.rejects(denied(new Error("DB 연결 실패")), /DB 연결 실패/);
});

test("화면은 권한 확인을 처리하지 않은 채 호출하지 않는다", () => {
  // 페이지에서 던진 권한 오류는 HTTP 500 화면이 된다. accessDeniedReason을 거치거나 try 안에서 불러야 한다.
  const root = join(process.cwd(), "src/app");
  const unhandled = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((path) => /(?:^|\/)(?:page|layout)\.tsx$/.test(path))
    .filter((path) =>
      readFileSync(join(root, path), "utf8")
        .split("\n")
        .some((line) => /^ {0,2}(?:(?:const|let) .+ = )?await (?:require\w+Access|requireHuman)\(/.test(line)));
  assert.deepEqual(unhandled, []);
});

test("서버 동작을 부르는 화면은 던져진 오류의 원문을 보여 주지 않는다", () => {
  // 운영 빌드는 서버 동작의 오류 원문을 "Minified React error #441"로 바꿔 전달한다.
  const root = join(process.cwd(), "src");
  // 이미지 업로드는 서버 동작이 아니라 fetch 응답에서 만든 문구를 보여 준다.
  const allowed = ["components/fleet/FleetConfigEditor.tsx"];
  const leaking = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".tsx") && !allowed.includes(path))
    .filter((path) => {
      const source = readFileSync(join(root, path), "utf8");
      return source.includes('from "@/lib/actions/') && /(\w+) instanceof Error \? \1\.message/.test(source);
    });
  assert.deepEqual(leaking, []);
});
