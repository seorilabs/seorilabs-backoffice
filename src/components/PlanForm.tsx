"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { createPlanningIssue } from "@/lib/actions/issues";
import { generatePlanningDraft } from "@/lib/actions/ai";

interface AppOption {
  repoFullName: string;
  displayName: string;
}

export function PlanForm({
  apps,
  aiEnabled,
}: {
  apps: AppOption[];
  aiEnabled: boolean;
}) {
  const [form, setForm] = useState({
    repoFullName: apps[0]?.repoFullName ?? "",
    title: "",
    summary: "",
    market: "",
    priority: "",
    owner: "",
    agent: "",
    intakeState: "",
    target: "",
    verification: "",
    labels: "",
  });
  const [pending, startTransition] = useTransition();
  const [aiPending, startAi] = useTransition();
  const [result, setResult] = useState<{ number: number; htmlUrl: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [registrationErrorRepository, setRegistrationErrorRepository] = useState<string | null>(null);
  const router = useRouter();

  function set<K extends keyof typeof form>(k: K, v: string) {
    setForm((f) => ({ ...f, [k]: v }));
  }

  function generateAi() {
    setError(null);
    setRegistrationErrorRepository(null);
    if (!form.repoFullName || !form.title.trim()) {
      setError("AI 초안은 레포와 제목이 필요합니다.");
      return;
    }
    startAi(async () => {
      try {
        const r = await generatePlanningDraft({
          repoFullName: form.repoFullName,
          title: form.title,
          idea: form.summary,
        });
        set("summary", r.text);
      } catch {
        setError("AI 초안을 만들지 못했습니다. 입력 내용은 그대로입니다. 잠시 후 다시 시도하고, 계속되면 앱 운영 권한을 확인해 주세요.");
      }
    });
  }

  function submit() {
    setError(null);
    setRegistrationErrorRepository(null);
    setResult(null);
    if (!form.repoFullName || !form.title.trim()) {
      setError("레포와 제목은 필수입니다.");
      return;
    }
    startTransition(async () => {
      try {
        const labels = form.labels
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        if (form.priority) labels.push(form.priority);
        const r = await createPlanningIssue({
          repoFullName: form.repoFullName,
          title: form.title,
          summary: form.summary,
          market: form.market || undefined,
          priority: form.priority || undefined,
          owner: form.owner || undefined,
          agent: form.agent || undefined,
          intakeState: form.intakeState || undefined,
          target: form.target || undefined,
          verification: form.verification || undefined,
          labels,
        });
        if (!r.ok) {
          setError(`${r.error} 이슈는 등록하지 않았습니다.`);
          return;
        }
        setResult(r);
        set("title", "");
        set("summary", "");
        router.refresh();
      } catch {
        setError("이슈 등록 결과를 확인하지 못했습니다. 입력 내용은 보존했습니다. 선택한 저장소의 GitHub 이슈를 먼저 확인하고 중복 등록을 피하세요.");
        setRegistrationErrorRepository(form.repoFullName);
      }
    });
  }

  return (
    <div className="max-w-2xl space-y-3">
      <Field label="레포 *">
        <select
          value={form.repoFullName}
          onChange={(e) => set("repoFullName", e.target.value)}
          className="input"
        >
          {apps.map((a) => (
            <option key={a.repoFullName} value={a.repoFullName}>
              {a.displayName} ({a.repoFullName})
            </option>
          ))}
        </select>
      </Field>
      <Field label="제목 *">
        <input className="input" value={form.title} onChange={(e) => set("title", e.target.value)} />
      </Field>
      <Field label="기획 내용 (본문)">
        <textarea
          className="input min-h-28"
          placeholder={
            aiEnabled
              ? "한 줄 아이디어만 적고 'AI 기획 초안 생성'을 눌러도 됩니다."
              : ""
          }
          value={form.summary}
          onChange={(e) => set("summary", e.target.value)}
        />
        {aiPending && (
          <p className="mt-1 text-xs text-violet-600">AI 기획 초안 생성중… (최대 수십초)</p>
        )}
      </Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Market">
          <input className="input" value={form.market} onChange={(e) => set("market", e.target.value)} />
        </Field>
        <Field label="Priority">
          <select className="input" value={form.priority} onChange={(e) => set("priority", e.target.value)}>
            <option value="">—</option>
            {["P1", "P2", "P3", "P4"].map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Owner">
          <input className="input" value={form.owner} onChange={(e) => set("owner", e.target.value)} />
        </Field>
        <Field label="Agent">
          <input className="input" value={form.agent} onChange={(e) => set("agent", e.target.value)} />
        </Field>
        <Field label="Intake State">
          <input className="input" value={form.intakeState} onChange={(e) => set("intakeState", e.target.value)} />
        </Field>
        <Field label="Target">
          <input className="input" value={form.target} onChange={(e) => set("target", e.target.value)} />
        </Field>
      </div>
      <Field label="Verification">
        <input className="input" value={form.verification} onChange={(e) => set("verification", e.target.value)} />
      </Field>
      <Field label="추가 라벨 (콤마구분)">
        <input
          className="input"
          placeholder="feature, retention"
          value={form.labels}
          onChange={(e) => set("labels", e.target.value)}
        />
      </Field>

      <div className="flex items-center gap-3 pt-1">
        <button
          type="button"
          disabled={pending}
          onClick={submit}
          className="rounded bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-700 disabled:opacity-50"
        >
          {pending ? "생성중…" : "GitHub 이슈 생성"}
        </button>
        {aiEnabled ? (
          <button
            type="button"
            disabled={aiPending || pending}
            onClick={generateAi}
            className="rounded border border-violet-300 bg-violet-50 px-4 py-2 text-sm font-medium text-violet-700 hover:bg-violet-100 disabled:opacity-50"
          >
            {aiPending ? "생성중…" : "✨ AI 기획 초안 생성"}
          </button>
        ) : (
          <button
            type="button"
            disabled
            title="FEATURE_GEMINI_ENABLED + GEMINI_API_KEY 필요"
            className="cursor-not-allowed rounded border border-neutral-300 px-4 py-2 text-sm text-neutral-400"
          >
            AI 초안 생성 (비활성)
          </button>
        )}
      </div>

      {error && (
        <div className="space-y-1 text-sm text-red-600">
          <p>{error}</p>
          {registrationErrorRepository && (
            <a
              className="underline"
              href={`https://github.com/${registrationErrorRepository}/issues`}
              target="_blank"
              rel="noreferrer"
            >
              GitHub 이슈 확인
            </a>
          )}
        </div>
      )}
      {result && (
        <p className="text-sm text-emerald-700">
          생성됨:{" "}
          <a className="underline" href={result.htmlUrl} target="_blank" rel="noreferrer">
            #{result.number}
          </a>
        </p>
      )}

      <style>{`.input{width:100%;border:1px solid #d4d4d4;border-radius:0.375rem;padding:0.45rem 0.6rem;font-size:0.875rem;background:white}`}</style>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-neutral-500">{label}</span>
      {children}
    </label>
  );
}
