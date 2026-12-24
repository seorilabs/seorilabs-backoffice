import Link from "next/link";

export function AccessDenied({ title }: { title: string }) {
  return (
    <section role="status" className="space-y-2 p-4 sm:p-8">
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="text-sm text-neutral-600">
        이 화면을 볼 권한이 없습니다. 필요하면 관리자에게 권한을 요청해 주세요.
      </p>
      <Link href="/work" className="text-sm text-blue-700 underline">
        할 일로 돌아가기
      </Link>
    </section>
  );
}
