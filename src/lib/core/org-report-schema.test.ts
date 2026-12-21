import assert from "node:assert/strict";
import test from "node:test";
import { evaluateMovement } from "@/lib/core/metric-highlights";
import {
  ORG_REPORT_SCHEMA_VERSION,
  parseOrgReportDocument,
  serializeMovement,
  type OrgReportDocument,
} from "@/lib/core/org-report-schema";

function sampleDocument(): OrgReportDocument {
  return {
    version: ORG_REPORT_SCHEMA_VERSION,
    refDate: "2026-08-31",
    generatedAt: "2026-09-01T02:00:00.000Z",
    origin: "published",
    summary: {
      ga4: { dau: 120, dauPrev: 100, newUsers: 12, engagedUsers: 80, adCompletions: 40, apps: 5 },
      console: {
        iaaKrw: 4_500,
        iaaPrevKrw: 4_000,
        iapTrxKrw: 0,
        iapSettlementKrw: 0,
        payingUsers: 0,
        listings: 6,
      },
    },
    platform: {
      android: { dau: 70, dauPrev: 60 },
      ios: { dau: 30, dauPrev: 25 },
      web: { dau: 20, dauPrev: 15 },
    },
    segments: {
      game: { apps: 4, dau: 100, dauPrev: 85, iaaKrw: 4_500, iapTrxKrw: 0 },
      app: { apps: 1, dau: 20, dauPrev: 15, iaaKrw: 0, iapTrxKrw: 0 },
    },
    apps: [
      {
        slug: "happy-farm",
        displayName: "행복 농장 타이쿤",
        type: "GAME",
        ga4: {
          date: "2026-08-31",
          dau: 60,
          dauPrev: 50,
          dau7dMedian: 48,
          newUsers: 6,
          d1Pct: 22,
          engagedUsers: 40,
          adCompletions: 30,
          dauAndroid: 40,
          dauIos: 10,
          dauWeb: 10,
        },
        listings: [
          {
            miniAppId: 31877,
            label: null,
            date: "2026-08-30",
            lagDays: 1,
            dau: 30,
            newUsers: 3,
            iaaKrw: 2_000,
            iapTrxKrw: 0,
            payingUsers: 0,
          },
        ],
      },
    ],
    movements: [],
    referrers: [{ dimension: "전체탭", rate: 0.8 }],
    narrative: "농장 상승이 두 소스에서 함께 보인다.",
    costs: {
      month: "2026-09",
      summaryLines: ["이번 달(2026-09) 종량제 현황"],
      warnings: [],
      figures: {
        github: { quotaMinutes: 120, includedMinutes: 3_000, grossUsd: 1.2, netUsd: 0 },
        gcp: { total: 15_000, currency: "KRW" },
        llm: { totalUsd: 3.4 },
        stability: null,
      },
    },
    consoleMeta: { refDate: "2026-08-30", lagDays: 1, listings: 6, onRefDate: 5, missing: [] },
  };
}

test("문서는 JSON 왕복 후에도 그대로 복원된다", () => {
  const doc = sampleDocument();
  const restored = parseOrgReportDocument(JSON.parse(JSON.stringify(doc)));
  assert.deepEqual(restored, doc);
});

test("알 수 없는 필드·버전 불일치는 재계산 강등(null)이다", () => {
  const doc = sampleDocument();
  assert.equal(parseOrgReportDocument({ ...doc, unknownField: 1 }), null);
  assert.equal(parseOrgReportDocument({ ...doc, version: ORG_REPORT_SCHEMA_VERSION + 1 }), null);
  assert.equal(parseOrgReportDocument(null), null);
  assert.equal(parseOrgReportDocument("문서 아님"), null);
});

test("Movement 직렬화는 spec 함수를 배제하고 metricKey 만 남긴다", () => {
  const movement = evaluateMovement({
    label: "행복 농장 타이쿤",
    metricKey: "ga4_dau",
    latest: 420,
    baseline: 250,
    date: "2026-08-31",
  });
  const snapshot = serializeMovement(movement);
  assert.equal(snapshot.metricKey, "ga4_dau");
  assert.equal(snapshot.verdict, "highlight");
  assert.ok(!("spec" in snapshot));
  // JSON 왕복이 값을 잃지 않는다(함수가 없으므로).
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot)), snapshot);
});

test("sample 이 없는 Movement 는 sample 키 자체를 만들지 않는다", () => {
  const movement = evaluateMovement({
    label: "체스",
    metricKey: "ga4_dau",
    latest: 10,
    baseline: 8,
    date: "2026-08-31",
  });
  assert.ok(!("sample" in serializeMovement(movement)));
});

test("지표와 재무 본문은 수집 건수와 서로 다른 목적의 지표를 섞지 않는다",async()=>{
 const {renderDailyEdition,renderFinancialEdition}=await import("@/lib/report/daily-presentation");
 const doc=sampleDocument();doc.apps[0].listings[0].avgSessionSec=42;
 const metrics=renderDailyEdition(doc,1);assert.match(metrics,/평균 이용 시간 \*\*42초\*\*/);assert.match(metrics,/08-30 기준/);assert.doesNotMatch(metrics,/수집 범위.*개|비용|광고 추정 수익|거래액/);
 const finance=renderFinancialEdition(doc);assert.doesNotMatch(finance,/활성 사용자|잔존율|이용 시간|수집 성공/);assert.match(finance,/거래액/);
 doc.summary.console.listings=0;doc.consoleMeta.refDate=null;assert.match(renderFinancialEdition(doc),/광고 추정 수익 미수집/);
});

test("재무 보고는 섹션별 목록에 실제 값만 굵게, 전일 대비를 이모지로 싣는다",async()=>{
 const {renderFinancialEdition}=await import("@/lib/report/daily-presentation");
 const {renderSlackMessage}=await import("@/lib/slack/message");
 const doc=sampleDocument();
 doc.summary.console.iapTrxKrw=33_000;doc.summary.console.payingUsers=4;
 doc.costs!.summaryLines.push("- Stability: 미설정 (STABILITY_API_KEY 없음)");
 doc.costs!.figures.llm=null;doc.costs!.summaryLines.push("- LLM: 조회 실패 (timeout)");
 doc.costs!.warnings=[{key:"gh-quota-70:2026-09",title:"GitHub Actions 포함분량 70% 소진",detail:"",evidence:[]}];
 const text=renderFinancialEdition(doc);
 const lines=text.split("\n");
 assert.equal(lines[0],"**💰 일간 재무 보고 · 2026-08-31**");
 assert.ok(lines.includes("**앱인토스** · 08-30 기준"));
 assert.ok(lines.includes("- 광고 추정 수익 **4,500원** 📈 +12.5%"));
 assert.ok(lines.includes("- 결제 거래액 **33,000원** · 결제자 4명"));
 assert.ok(lines.includes("- GitHub Actions **4%** · 120/3,000분 · 실청구 $0"));
 assert.ok(lines.includes("- GCP **15,000원**"));
 assert.ok(lines.includes("- 미설정 · Stability"));
 assert.ok(lines.includes("- ⚠️ 조회 실패 · LLM"));
 assert.equal(lines.at(-1),"⚠️ 비용 경고 1건 · GitHub Actions 포함분량 70% 소진");
 assert.doesNotMatch(text,/서로 다른 금액|종량제 현황|https?:/);
 // 제목은 Slack header, 섹션 값은 목록 항목으로 나뉘어 문단 하나에 섞이지 않는다.
 const message=renderSlackMessage(text);
 assert.equal(message.blocks[0].type,"header");
 const elements=(message.blocks[1].elements as {type:string}[]).map(e=>e.type);
 assert.equal(elements.filter(type=>type==="rich_text_list").length,lines.filter(line=>line.startsWith("- ")).length);
});

test("공급자 금액은 잠정치를 표시하고 확정치끼리만 전일과 비교한다",async()=>{
 const {renderFinancialEdition}=await import("@/lib/report/daily-presentation");
 const doc=sampleDocument();
 const point=(day:string,value:number,valueStatus:"settled"|"provisional"="settled")=>({day,value,numerator:null,denominator:null,state:"observed" as const,valueStatus,sourceHash:"h",sourceUri:"u",runId:"r",configRevisionId:"c"});
 const series=(source:string,metric:"purchase_proceeds"|"ad_estimated_revenue",points:ReturnType<typeof point>[],timeZone:string)=>({appId:"a",appName:"행복 농장 타이쿤",source,account:"a",resource:"r",reportType:"t",timeZone,metric,segment:"",assessmentDay:points.at(-1)!.day,currency:"USD",unit:"통화",definition:"",weekdayBaseline:null,weekdayObservations:0,points,dimensions:[],verdict:"insufficient" as const});
 doc.edition={cutoffAt:"2026-09-01T00:00:00Z",dueAt:"2026-09-01T02:00:00Z",frozenAt:"2026-09-01T01:00:00Z",inputHash:"",sources:[],trend:[],conclusions:[],weekly:[],context:[],changes:[],cohorts:[],actions:[],
  providerMetrics:[series("apple-analytics","purchase_proceeds",[point("2026-08-29",20),point("2026-08-30",25)],"America/Los_Angeles"),series("admob","ad_estimated_revenue",[point("2026-08-30",3),point("2026-08-31",2.5,"provisional")],"Asia/Seoul")]};
 const text=renderFinancialEdition(doc);
 assert.match(text,/- 행복 농장 타이쿤 · App Store 구매 수익 \*\*\$25\*\* 📈 \+25% · 08-30 PT/);
 assert.match(text,/- 행복 농장 타이쿤 · AdMob 광고 추정 수익 \*\*\$2\.5\*\* 잠정\n/);
});

test("지표 보고는 같은 앱 집합일 때만 전일 대비를 싣고 주목할 변화를 이모지로 표시한다",async()=>{
 const {renderDailyEdition}=await import("@/lib/report/daily-presentation");
 const doc=sampleDocument();
 doc.movements=[serializeMovement(evaluateMovement({label:"행복 농장 타이쿤",metricKey:"ga4_dau",latest:420,baseline:250,date:"2026-08-31"}))];
 const text=renderDailyEdition(doc,2);
 assert.match(text,/^\*\*📊 일간 지표 보고 · 2026-08-31 · v2\*\*/);
 assert.match(text,/- 활성 사용자 \*\*120명\*\* 📈 \+20%/);
 // 추이가 없으면 신규·광고 완료는 비교값을 만들지 않는다.
 assert.match(text,/- 신규 사용자 \*\*12명\*\*\n/);
 assert.match(text,/- 📈 행복 농장 타이쿤 DAU \*\*420명\*\* \+68% · 평소 250명/);
 doc.movements=[];
 assert.match(renderDailyEdition(doc,2),/- ➖ 기준선을 넘는 변화 없음/);
});
