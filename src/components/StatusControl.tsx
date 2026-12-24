"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { AppStatus } from "@prisma/client";
import { setAppStatus } from "@/lib/actions/lifecycle";
import { isDisabledAppStatus } from "@/lib/domain/app-visibility";

type WritableStatus = Exclude<AppStatus, "DEPRECATED">;

// 앱 운영 상태 토글. 비활성(DEPRECATED)은 관리자 서비스에서 복구한다.
const NEXT: Record<WritableStatus, Array<{ to: WritableStatus; label: string; tone: string }>> = {
  ACTIVE: [
    { to: "PAUSED", label: "자동 운영 중지", tone: "bg-amber-600 hover:bg-amber-500" },
  ],
  PAUSED: [
    { to: "ACTIVE", label: "자동 운영 재개", tone: "bg-emerald-600 hover:bg-emerald-500" },
  ],
};

export function StatusControl({ appId, status }: { appId: string; status: AppStatus }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  if (isDisabledAppStatus(status)) return null;

  function change(to: WritableStatus) {
    setError(null);
    startTransition(async () => {
      try {
        await setAppStatus(appId, to);
        router.refresh();
      } catch {
        setError("운영 상태를 바꾸지 못했습니다. 이 앱의 운영 권한이 있는지 확인해 주세요.");
      }
    });
  }

  return (
    <div className="space-y-2">
      <p className="text-xs text-neutral-500">
        {status === "PAUSED"
          ? "백오피스의 자동 작업과 해당 수집 대상에서 제외된 상태입니다."
          : "자동 운영을 중지하면 백오피스의 자동 작업과 해당 수집 대상에서 제외됩니다."}
        {" "}스토어 판매나 게임 서버는 중단하지 않습니다.
      </p>
      <div className="flex flex-wrap items-center gap-2">
      {NEXT[status].map((opt) => (
        <button
          key={opt.to}
          type="button"
          disabled={pending}
          onClick={() => change(opt.to)}
          className={`rounded px-3 py-1 text-xs font-medium text-white disabled:opacity-50 ${opt.tone}`}
        >
          {pending ? "처리중…" : opt.label}
        </button>
      ))}
      </div>
      {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
    </div>
  );
}
