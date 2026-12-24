import { PlatformAccessError } from "@/lib/platform/access";
import { SupervisorError } from "@/lib/supervisor/contracts";

/**
 * 화면을 볼 수 없으면 사용자에게 보일 사유를, 볼 수 있으면 null을 돌려준다.
 * 페이지에서 권한 오류를 그대로 던지면 HTTP 500 화면이 되므로 호출한 화면이 AccessDenied를 대신 보여 준다.
 * 권한 확인과 무관한 오류는 숨기지 않는다.
 */
export async function accessDeniedReason(check: () => Promise<unknown>): Promise<string | null> {
  try {
    await check();
    return null;
  } catch (error) {
    if (error instanceof PlatformAccessError) return error.message;
    if (error instanceof SupervisorError && (error.status === 401 || error.status === 403)) {
      return "이 화면을 볼 권한이 없습니다.";
    }
    throw error;
  }
}
