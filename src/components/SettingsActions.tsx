"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { reconcileNow, seedRegistryAction } from "@/lib/actions/sync";

function failureText(result: { state: string; failed: number }): string {
  return result.state === "busy"
    ? "같은 작업이 이미 실행 중입니다. 끝난 뒤 다시 눌러 주세요."
    : `일부를 처리하지 못했습니다. 실패 ${result.failed}건`;
}

export function SettingsActions() {
  const [pending, startTransition] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  function run(kind: "reconcile" | "seed") {
    setMsg(null);
    setError(null);
    startTransition(async () => {
      try {
        if (kind === "reconcile") {
          const r = await reconcileNow();
          if (!r.ok) return setError(failureText(r));
          setMsg(`리싱크 완료: ${r.repos}개 레포`);
        } else {
          const r = await seedRegistryAction();
          if (!r.ok) return setError(failureText(r));
          setMsg(
            `시드 완료: ${r.seeded} upsert / ${r.skipped} skip / ${r.backfilled} backfill / ${r.platformBound} platform binding`,
          );
        }
        router.refresh();
      } catch {
        // 운영 빌드는 서버 오류 원문을 화면에 전달하지 않는다. 확인할 것을 직접 안내한다.
        setError("실행을 마치지 못했습니다. 관리자 권한이 있는지 확인해 주세요.");
      }
    });
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-2">
        <button
          type="button"
          disabled={pending}
          onClick={() => run("seed")}
          className="rounded bg-neutral-900 px-3 py-1.5 text-sm text-white hover:bg-neutral-700 disabled:opacity-50"
        >
          레지스트리 시드/재스캔
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => run("reconcile")}
          className="rounded border border-neutral-300 px-3 py-1.5 text-sm hover:bg-neutral-100 disabled:opacity-50"
        >
          전체 리싱크
        </button>
      </div>
      {pending && <p className="text-xs text-neutral-500">실행 중… (레포 수에 따라 수 분 소요)</p>}
      {msg && <p className="text-xs text-emerald-700">{msg}</p>}
      {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
    </div>
  );
}
