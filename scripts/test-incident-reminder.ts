// 이어지는 예약 작업 실패를 새 메시지로 다시 알리는지 실제 outbox와 가짜 Slack으로 확인한다.
import assert from "node:assert/strict";
import { prisma } from "@/lib/prisma";
import { recordIncident, recoverIncident } from "@/lib/notifications/incidents";
import { recordCollectionIssue } from "@/lib/notifications/collection-issues";
import { drainAllNotifications } from "@/lib/notifications/deploy";

const url = new URL(process.env.DATABASE_URL ?? "");
if (url.hostname !== "127.0.0.1" || !url.pathname.endsWith("_contract_test")) throw Error("ISOLATED_DATABASE_REQUIRED");
Object.assign(process.env, { SLACK_ENABLED: "true", SLACK_WORKSPACE_ID: "T000QA", SLACK_APP_ID: "A000QA", SLACK_BOT_TOKEN: "isolated-fixture",
  SLACK_CHANNEL_BATCH_MONITORING_ID: "C000BATCH", SLACK_CHANNEL_OPS_ALERTS_ID: "C000OPS" });
const calls: { update: boolean; channel: string; ts: string; text: string }[] = [];
globalThis.fetch = async (input, options) => {
  const address = new URL(String(input));
  assert.equal(address.origin, "https://slack.com", "검수 중 실제 외부 요청 금지");
  const update = address.pathname === "/api/chat.update", body = JSON.parse(String(options?.body ?? "{}"));
  assert.ok(update || address.pathname === "/api/chat.postMessage");
  const ts = update ? String(body.ts) : `2200000000.${String(calls.length + 1).padStart(6, "0")}`;
  calls.push({ update, channel: String(body.channel), ts, text: JSON.stringify(body) });
  return Response.json({ ok: true, channel: body.channel, ts, message: { text: body.text, blocks: body.blocks } });
};
const at = (day: number, hour: number, minute = 0) => new Date(Date.UTC(2202, 0, 1 + day, hour, minute));
/** 이번 신호로 나간 Slack 요청만 돌려준다. */
async function deliver(action: () => Promise<unknown>) {
  const before = calls.length;
  await action();
  await drainAllNotifications(100);
  return calls.slice(before);
}
const collection = (day: number, hour: number, failed: boolean, minute = 0) => deliver(() => recordCollectionIssue({ job: "book-sales-kdp", runId: `run-${day}-${hour}-${minute}`, at: at(day, hour, minute), failed,
  target: "KDP 판매 보고서 수집", items: ["예약 수집 실행"], period: `${day}`, cause: "KDP_AUTH_REQUIRED", action: "로그인 상태를 확인하세요." }));
const batch = (signalId: string, detectedAt: Date, source = "scheduled-batch") => deliver(() => recordIncident({ source, kind: "k8s:platform:backoffice-reconcile", severity: "warning", summary: "GitHub 이력 대조 실패", signalId, detectedAt }));

async function main() {
  const first = await collection(0, 0, true);
  assert.deepEqual(first.map((call) => [call.update, call.channel]), [[false, "C000BATCH"]]);
  assert.doesNotMatch(first[0].text, /일째/);
  assert.equal((await collection(0, 6, true)).length, 0, "같은 날의 같은 실패는 다시 알리지 않는다");
  // 예약 실행이 전날보다 조금 일찍 끝나도 매일 알린다.
  const second = await collection(0, 23, true, 58);
  assert.deepEqual(second.map((call) => call.update), [false], "다음 날의 실패는 새 메시지로 알린다");
  assert.notEqual(second[0].ts, first[0].ts);
  assert.match(second[0].text, /2일째/);
  assert.equal((await collection(1, 6, true)).length, 0);
  const third = await collection(2, 0, true);
  assert.deepEqual(third.map((call) => call.update), [false]);
  assert.match(third[0].text, /3일째/);
  const recovered = await collection(3, 0, false);
  assert.deepEqual(recovered.map((call) => [call.update, call.ts]), [[true, third[0].ts]], "복구는 가장 최근 메시지에 표시한다");
  assert.match(recovered[0].text, /해결/);

  // 매분 도는 작업이 자정을 넘겨 계속 실패해도 하루 한 번 수준이다.
  let posts = 0;
  for (let minute = 0; minute < 180; minute += 10) posts += (await batch(`minute-${minute}`, at(10, 14, minute))).filter((call) => !call.update).length;
  assert.equal(posts, 1);
  const again = (await batch("minute-next", at(11, 10, 30))).filter((call) => !call.update);
  assert.equal(again.length, 1);
  assert.match(again[0].text, /2일째/);

  // 결제처럼 건별로 처리하는 장애는 기존처럼 같은 카드를 수정한다.
  assert.deepEqual((await batch("order-1", at(20, 0), "purchase")).map((call) => call.update), [false]);
  assert.deepEqual((await batch("order-2", at(22, 0), "purchase")).map((call) => call.update), [true]);

  // 다시 알리기 전에 복구되면 해결된 장애를 새 메시지로 만들지 않는다.
  await batch("late-1", at(30, 0), "collection");
  const late = await deliver(async () => {
    const input = { source: "collection", kind: "k8s:platform:backoffice-reconcile" };
    await recordIncident({ ...input, severity: "warning", summary: "늦은 재알림", signalId: "late-2", detectedAt: at(31, 0) });
    await recoverIncident({ ...input, signalId: "late-3", recoveredAt: at(31, 1) });
  });
  assert.ok(late.length > 0 && late.every((call) => call.update));
  console.log(JSON.stringify({ status: "passed", checks: ["daily-reminder", "same-day-quiet", "recover-latest", "frequent-job-bound", "other-sources-unchanged", "recovered-before-delivery"] }));
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
