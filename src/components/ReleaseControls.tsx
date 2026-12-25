"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import {
  createReleaseAction,
  listAppTagsAction,
  deployAction,
  promoteToProductionAction,
  prepareAppStoreAction,
  submitAppStoreAction,
  generateReleaseNoteAction,
} from "@/lib/actions/release";

const TARGET_LABEL: Record<string, string> = {
  AIT: "AppsInToss",
  PLAY: "Google Play",
  APPSTORE: "App Store",
  ALL: "전체 후보(Deploy All)",
};

// App.marketTargets(소문자) → 배포 대상 후보(+2개 이상이면 ALL).
function targetsFrom(marketTargets: string[]): string[] {
  const out: string[] = [];
  if (marketTargets.includes("ait")) out.push("AIT");
  if (marketTargets.includes("play")) out.push("PLAY");
  if (marketTargets.includes("appstore")) out.push("APPSTORE");
  if (out.length > 1) out.push("ALL");
  return out;
}

export function ReleaseControls({
  appId,
  targets,
  notesByTag,
}: {
  appId: string;
  targets: string[];
  /** 서버에서 미리 가져온 출시노트가 있는 태그 버전 목록. 출시노트 생성 버튼 노출 여부를 결정한다. */
  notesByTag: string[];
}) {
  const markets = targetsFrom(targets);
  const [pending, start] = useTransition();
  const [bump, setBump] = useState("patch");
  const [explicitTag, setExplicitTag] = useState("");
  const [relMsg, setRelMsg] = useState<string | null>(null);
  const [tags, setTags] = useState<string[]>([]);
  const [tag, setTag] = useState("");
  const [target, setTarget] = useState(markets[0] ?? "");
  const [depMsg, setDepMsg] = useState<string | null>(null);
  // 서버에서 받은 초기값을 그대로 쓰되, 방금 생성된 태그를 즉시 추가해서 승격 버튼으로 전환되게 한다.
  const [notesByTagLocal, setNotesByTagLocal] = useState<string[]>(notesByTag);
  const noteSet = useMemo(() => new Set(notesByTagLocal), [notesByTagLocal]);
  const hasNotesForTag = !!tag && noteSet.has(tag);

  useEffect(() => {
    let alive = true;
    listAppTagsAction(appId)
      .then((r) => {
        if (!alive) return;
        setTags(r.tags);
        if (r.tags[0]) setTag(r.tags[0]);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [appId]);

  function doRelease() {
    setRelMsg(null);
    start(async () => {
      const r = await createReleaseAction(appId, bump, explicitTag);
      if (r.ok) {
        setRelMsg(`✅ ${r.tag} + GitHub Release 생성됨 — 출시노트 번역 중`);
        setExplicitTag("");
        const t = await listAppTagsAction(appId);
        setTags(t.tags);
        if (t.tags[0]) setTag(t.tags[0]);
      } else {
        setRelMsg(`실패: ${r.error}`);
      }
    });
  }

  function doDeploy() {
    if (!tag || !target) return;
    if (!window.confirm(
      `${tag} → ${TARGET_LABEL[target]} 빌드/내부 업로드를 실행할까요?\n`
        + "심사 제출·승인·공개 배포는 포함되지 않습니다.",
    )) return;
    setDepMsg(null);
    start(async () => {
      const r = await deployAction(appId, tag, target);
      setDepMsg(
        r.ok
          ? `🚀 ${TARGET_LABEL[target]} 후보 실행 트리거됨 — 처리·QA·심사·공개는 별도`
          : `실패: ${r.error}`,
      );
    });
  }

  const [subMsg, setSubMsg] = useState<string | null>(null);
  const [noteMsg, setNoteMsg] = useState<string | null>(null);

  function doPromote() {
    if (!tag) return;
    if (!window.confirm(`${tag} 의 내부 빌드를 Google Play 프로덕션으로 승격(심사 제출)할까요?`))
      return;
    setSubMsg(null);
    start(async () => {
      const r = await promoteToProductionAction(appId, tag);
      setSubMsg(
        r.ok ? `⬆️ 프로덕션 승격 트리거됨 — 완료 시 알림` : `실패: ${r.error}`,
      );
    });
  }

  function doGenerateNote() {
    if (!tag) return;
    setNoteMsg(null);
    start(async () => {
      const r = await generateReleaseNoteAction(appId, tag);
      if (r.ok && r.status === "created") {
        const prev = r.previousVersion;
        const baseInfo = prev
          ? ` — 비교 기준 ${prev} → ${tag}`
          : " — 첫 출시노트(비교 기준 없음)";
        const marketSummary = r.markets.length
          ? ` (마켓 ${r.markets.length}개: ${r.markets.join("/")})`
          : "";
        setNotesByTagLocal((prevTags) =>
          prevTags.includes(tag) ? prevTags : [...prevTags, tag],
        );
        setNoteMsg(
          `✅ ${tag} 출시노트 생성됨${marketSummary}${baseInfo} — 아래 출시노트 섹션에서 마켓별 카드 확인`,
        );
      } else if (r.ok && r.status === "exists") {
        const marketSummary = r.markets.length
          ? ` (${r.markets.join("/")})`
          : "";
        setNoteMsg(
          `ℹ️ ${tag} 출시노트가 이미 있습니다${marketSummary} — 아래 출시노트 섹션에서 확인`,
        );
      } else if (!r.ok && r.status === "llm-not-configured") {
        setNoteMsg(`⚠️ ${r.error}`);
      } else {
        setNoteMsg(`실패: ${(r as { error?: string }).error ?? "알 수 없음"}`);
      }
    });
  }

  function doPrepareAppStore() {
    if (!tag) return;
    setSubMsg(null);
    start(async () => {
      const r = await prepareAppStoreAction(appId, tag);
      setSubMsg(
        !r.ok
          ? `실패: ${r.error}`
          : r.ready
            ? `📝 심사 준비 완료 — 이제 '심사 제출' 가능`
            : `⏳ 준비됨(노트 반영). ${r.reason ?? "빌드 처리 대기 중"}`,
      );
    });
  }

  function doSubmitAppStore() {
    if (!tag) return;
    if (!window.confirm(`${tag} 를 App Store 심사에 제출할까요? (되돌리기 어려움)`)) return;
    setSubMsg(null);
    start(async () => {
      const r = await submitAppStoreAction(appId, tag);
      setSubMsg(r.ok ? `🚀 App Store 심사 제출됨` : `실패: ${r.error}`);
    });
  }

  const btn =
    "rounded border border-neutral-300 px-2.5 py-1 text-sm hover:bg-neutral-50 disabled:opacity-50";
  const primary =
    "rounded bg-neutral-900 px-3 py-1 text-sm text-white hover:bg-neutral-700 disabled:opacity-50";
  const sel = "rounded border border-neutral-300 px-2 py-1 text-sm";

  return (
    <div className="flex flex-col gap-4">
      {/* 릴리즈 태그 + GitHub Release 즉시 생성, 출시노트는 webhook 후 비동기 생성 */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="w-20 text-xs font-medium text-neutral-500">릴리즈</span>
        <select
          value={bump}
          onChange={(e) => setBump(e.target.value)}
          disabled={pending}
          className={sel}
        >
          <option value="patch">patch</option>
          <option value="minor">minor</option>
          <option value="major">major</option>
        </select>
        <input
          type="text"
          value={explicitTag}
          onChange={(event) => setExplicitTag(event.target.value)}
          disabled={pending}
          placeholder="직접 지정 v1.2.3 - 선택"
          aria-label="직접 지정 릴리즈 태그"
          className="w-44 rounded border border-neutral-300 px-2 py-1 text-sm"
        />
        <button onClick={doRelease} disabled={pending} className={primary}>
          🚀 릴리즈 태그 생성
        </button>
        {relMsg && <span className="text-xs text-neutral-600">{relMsg}</span>}
      </div>

      {/* 릴리즈 태그 기준 마켓 배포 */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="w-20 text-xs font-medium text-neutral-500">후보 실행</span>
        {markets.length === 0 ? (
          <span className="text-xs text-neutral-400">배포 마켓 미설정</span>
        ) : tags.length === 0 ? (
          <span className="text-xs text-neutral-400">릴리즈 태그 없음 — 먼저 생성하세요</span>
        ) : (
          <>
            <select
              value={tag}
              onChange={(e) => setTag(e.target.value)}
              disabled={pending}
              className={sel}
            >
              {tags.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <select
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              disabled={pending}
              className={sel}
            >
              {markets.map((m) => (
                <option key={m} value={m}>
                  {TARGET_LABEL[m]}
                </option>
              ))}
            </select>
            <button onClick={doDeploy} disabled={pending} className={btn}>
              📦 빌드/내부 업로드
            </button>
          </>
        )}
        {depMsg && <span className="text-xs text-neutral-600">{depMsg}</span>}
      </div>

      {/* 업로드 이후 마켓 마무리: Google 프로덕션 승격 / App Store 심사 준비·제출 */}
      {tags.length > 0 && (markets.includes("PLAY") || markets.includes("APPSTORE")) && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-20 text-xs font-medium text-neutral-500">심사</span>
          {markets.includes("PLAY") &&
            (hasNotesForTag ? (
              <button onClick={doPromote} disabled={pending} className={btn} title="내부 빌드를 재빌드 없이 프로덕션 트랙으로 승격 + 심사 제출">
                ⬆️ Play 프로덕션 승격
              </button>
            ) : (
              <button onClick={doGenerateNote} disabled={pending} className={btn} title={`${tag} 의 다국어 출시노트가 아직 없습니다. LLM으로 생성합니다.`}>
                📝 출시노트 생성
              </button>
            ))}
          {markets.includes("APPSTORE") && (
            <>
              <button onClick={doPrepareAppStore} disabled={pending} className={btn} title="App Store 버전 생성 + 언어별 what's new + 빌드 연결">
                📝 심사 준비
              </button>
              <button onClick={doSubmitAppStore} disabled={pending} className={btn} title="App Store 심사에 제출(되돌리기 어려움)">
                🚀 심사 제출
              </button>
              {!hasNotesForTag && !markets.includes("PLAY") && (
                <button onClick={doGenerateNote} disabled={pending} className={btn} title={`${tag} 의 다국어 출시노트가 아직 없습니다. 심사 제출 전에 생성하면 what's new가 채워집니다.`}>
                  📝 출시노트 생성
                </button>
              )}
            </>
          )}
          {subMsg && <span className="text-xs text-neutral-600">{subMsg}</span>}
          {noteMsg && (
            <span className="text-xs text-neutral-600">
              {noteMsg}{" "}
              <a
                href="#release-notes-section"
                className="text-blue-600 hover:underline"
              >
                출시노트 섹션으로 ↓
              </a>
            </span>
          )}
        </div>
      )}

      <p className="text-[11px] text-neutral-400">
        명시적 stable 태그만 사용합니다. 이 실행은 후보 빌드와 허용된 내부 업로드까지입니다.
        처리, 실기기 QA, 심사 제출, 승인, production 배포, 공개 상태는 각각 별도 gate로 확인합니다.
      </p>
    </div>
  );
}
