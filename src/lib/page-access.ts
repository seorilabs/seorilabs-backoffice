import { PlatformAccessError } from "@/lib/platform/access";
import { SupervisorError } from "@/lib/supervisor/contracts";

/**
 * 화면을 볼 권한이 없으면 true. 페이지에서 권한 오류를 그대로 던지면 HTTP 500 화면이 되므로,
 * 호출한 화면이 AccessDenied를 대신 보여 준다. 권한과 무관한 오류는 숨기지 않는다.
 */
export async function isAccessDenied(check: () => Promise<unknown>): Promise<boolean> {
  try {
    await check();
    return false;
  } catch (error) {
    if (error instanceof PlatformAccessError) return true;
    if (error instanceof SupervisorError && (error.status === 401 || error.status === 403)) return true;
    throw error;
  }
}
