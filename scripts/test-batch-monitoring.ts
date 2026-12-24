// 전용 DB를 prisma db push --force-reset으로 준비한 뒤 한 번 실행한다.
import assert from "node:assert/strict";
import { prisma } from "@/lib/prisma";
import { ingestBatchResults } from "@/lib/operations-batches/service";
import { drainAllNotifications } from "@/lib/notifications/deploy";

const url = new URL(process.env.DATABASE_URL ?? "");
if (url.hostname !== "127.0.0.1" || url.pathname !== "/backoffice_batch_monitoring_test") throw Error("ISOLATED_BATCH_DATABASE_REQUIRED");
const date = "2201-01-01";
const at = (minutes: number) => new Date(`${date}T00:00:00Z`).getTime() + minutes * 60000;
const captured: Array<{ url: string; method: string; body: Record<string, unknown> }> = [];
const originalFetch = globalThis.fetch;

async function main() {
  process.env.SLACK_ENABLED = "true";
  process.env.SLACK_WORKSPACE_ID = "T000BATCH";
  process.env.SLACK_APP_ID = "A000BATCH";
  process.env.SLACK_BOT_TOKEN = "isolated-fixture";
  process.env.SLACK_CHANNEL_BATCH_MONITORING_ID = "C000BATCH";
  process.env.SLACK_CHANNEL_OPS_ALERTS_ID = "C000OPS";
  const messages = new Map<string, Record<string, unknown>>();
  globalThis.fetch = async (input, options) => {
    const address = new URL(String(input));
    assert.equal(address.origin, "https://slack.com", "검수 중 실제 외부 요청 금지");
    assert.ok(["/api/chat.postMessage", "/api/chat.update"].includes(address.pathname), "예상하지 않은 Slack API 요청");
    assert.equal(options?.method, "POST");
    const body = JSON.parse(String(options?.body ?? "{}"));
    assert.match(String(body.channel), /^C[A-Z0-9]+$/);
    captured.push({ url: address.href, method: options?.method ?? "", body });
    const ts = address.pathname === "/api/chat.update" ? String(body.ts) : `2200000000.${String(captured.length).padStart(6, "0")}`;
    assert.match(ts, /^\d+\.\d+$/);
    const key = `${body.channel}:${ts}`;
    if (address.pathname === "/api/chat.update" && !messages.has(key)) return Response.json({ ok: false, error: "message_not_found" });
    messages.set(key, body);
    return Response.json({ ok: true, channel: body.channel, ts, message: { text: body.text, blocks: body.blocks } });
  };
  const local = async (id: string, status: string, minute: number) => ingestBatchResults({ kind: "local", run: {
    id, name: "book-sales-kdp", status, startedAt: new Date(at(minute)).toISOString(), completedAt: new Date(at(minute) + 30000).toISOString(),
    expected: 3, verified: status === "succeeded" ? 3 : 0, ...(status === "failed" ? { errorCode: "KDP_DOWNLOAD_FAILED" } : {}),
  } }, new Date(at(minute + 1)));
  const first = "11111111-1111-4111-8111-111111111111";
  const second = "22222222-2222-4222-8222-222222222222";
  await local(first, "failed", 1);
  await local(first, "failed", 1);
  await drainAllNotifications(100);
  assert.equal(captured.filter((request) => request.url.endsWith("/chat.postMessage") && request.body.channel === "C000BATCH").length, 1);
  assert.equal(captured.filter((request) => request.url.endsWith("/chat.postMessage") && request.body.channel === "C000OPS").length, 0, "수집 실패는 장애 채널에 겹쳐 보내지 않는다");
  await local(second, "succeeded", 2);
  await drainAllNotifications(100);
  assert.ok(captured.some((request) => request.url.endsWith("/chat.update") && request.body.channel === "C000BATCH"), "복구는 실패 카드에 표시한다");
  const beforeSuccess = captured.length;
  await local("44444444-4444-4444-8444-444444444444", "succeeded", 4);
  await drainAllNotifications(100);
  assert.equal(captured.length, beforeSuccess, "정상 실행은 알리지 않는다");

  process.env.SLACK_CHANNEL_BATCH_MONITORING_ID = "";
  const third = "33333333-3333-4333-8333-333333333333";
  await local(third, "failed", 6);
  const before = captured.length;
  await drainAllNotifications(100);
  const missingChannel = await prisma.notificationDelivery.findFirstOrThrow({ where: { destinationKey: "batch-monitoring" }, orderBy: { createdAt: "desc" } });
  assert.notEqual(missingChannel.status, "SENT");
  assert.equal(captured.length, before);
  assert.ok(captured.every((request) => !JSON.stringify(request.body).includes("isolated-fixture")));
  console.log(JSON.stringify({ passed: true, verified: ["KDP per-run dedupe", "collection failure stays out of ops alerts", "incident recovery", "success not sent", "missing channel not sent", "Slack HTTP delivery readback"],
    messages: captured.filter((request) => request.body.channel === "C000BATCH").map((request) => request.body) }));
}
main().finally(async () => { globalThis.fetch = originalFetch; await prisma.$disconnect(); });
