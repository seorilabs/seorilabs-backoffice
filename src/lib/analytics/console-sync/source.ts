import { z } from "zod";
import { AIT_WORKSPACE_ID, AIT_LISTINGS } from "../ait-apps";
import { containsConsoleSecret, type ConsoleMetricsSource, type ConsoleSourceTarget } from "../console-source";
import type { ConsoleReader, ConsoleReadTool } from "./client";
import { normalizeConsoleResponses } from "./mapper";
import { ConsoleSyncError, consoleErrorCode } from "./oauth";
const fatal = new Set(["REAUTHENTICATION_REQUIRED", "OAUTH_ROTATION_REQUIRES_REVIEW", "OAUTH_REFRESH_OUTCOME_UNKNOWN", "OAUTH_CLIENT_CONFIGURATION_INVALID", "OAUTH_RESOURCE_CONFIGURATION_INVALID", "OAUTH_REFRESH_NOT_SUPPORTED", "OAUTH_REQUEST_REJECTED", "RATE_LIMITED"]);
export interface ConsoleMiniApp { miniAppId: number; title: string; live: boolean; firstReleaseDay: string | null; }
const miniAppsSchema = z.object({ miniApps: z.array(z.object({ miniAppId: z.number().int(), title: z.string(),
  miniAppStatus: z.string().nullable(), firstReleaseDate: z.tuple([z.number().int(), z.number().int(), z.number().int()]).nullable() })) });
export class McpConsoleMetricsSource implements ConsoleMetricsSource {
  constructor(private readonly reader: ConsoleReader) {}
  async verifyWorkspace() {
    const result = z.object({ workspaces: z.array(z.object({ id: z.number() })) }).safeParse(await this.reader.call("workspace_overview", {}));
    if (!result.success || !result.data.workspaces.some((w) => w.id === AIT_WORKSPACE_ID)) throw new ConsoleSyncError("CONSOLE_WORKSPACE_MISMATCH");
  }
  /** 워크스페이스의 미니앱 목록. 운영 여부와 첫 출시일은 콘솔 응답만 근거로 쓴다. */
  async listMiniApps(): Promise<ConsoleMiniApp[]> {
    const result = miniAppsSchema.safeParse(await this.reader.call("miniapp_list_overview", { workspaceId: AIT_WORKSPACE_ID }));
    if (!result.success || !result.data.miniApps.length) throw new ConsoleSyncError("CONSOLE_RESPONSE_INVALID");
    return result.data.miniApps.map(({ miniAppId, title, miniAppStatus, firstReleaseDate }) => ({ miniAppId, title, live: miniAppStatus === "LIVE",
      firstReleaseDay: firstReleaseDate && firstReleaseDate.map((part) => String(part).padStart(2, "0")).join("-") }));
  }
  async queryListing(target: ConsoleSourceTarget, start: string, end: string, settledThrough?: string) {
    if (target.workspaceId !== AIT_WORKSPACE_ID || !AIT_LISTINGS.some((l) => l.appSlug === target.slug && l.miniAppId === target.miniAppId)) throw new ConsoleSyncError("CONSOLE_LISTING_MISMATCH");
    const common = { workspaceId: target.workspaceId, miniAppId: target.miniAppId };
    const period = { startDate: start, endDate: end };
    const requests: Array<[string, ConsoleReadTool, Record<string, unknown>]> = [
      ["dau", "dashboard_dau", { ...common, request: { ...period, timeUnit: "DAY" } }], ["session", "dashboard_session", { ...common, request: { ...period, timeUnit: "DAY" } }],
      ["android", "dashboard_revenue_iaa", { ...common, request: { ...period, osType: "ANDROID" } }], ["ios", "dashboard_revenue_iaa", { ...common, request: { ...period, osType: "IOS" } }],
      ["iap", "dashboard_revenue_iap", { ...common, request: { ...period, timeUnitType: "DAY" } }],
      ["total", "dashboard_revenue_iaa", { ...common, request: period }],
    ];
    const responses: Record<string, unknown> = {}; const errors: { metric: string; code: string }[] = [];
    for (let offset = 0; offset < requests.length; offset += 2) {
      const results = await Promise.allSettled(requests.slice(offset, offset + 2).map(async ([key, tool, args]) => {
        const response = await this.reader.call(tool, args);
        if (containsConsoleSecret(response)) throw new ConsoleSyncError("CONSOLE_RESPONSE_CONTAINS_CREDENTIAL");
        return { key, response };
      }));
      for (const [index, result] of results.entries()) {
        if (result.status === "fulfilled") responses[result.value.key] = result.value.response;
        else { const code = consoleErrorCode(result.reason); if (fatal.has(code)) throw new ConsoleSyncError(code); errors.push({ metric: requests[offset + index][0], code }); }
      }
    }
    const normalized = normalizeConsoleResponses(responses, start, end, settledThrough);
    errors.push(...normalized.invalidResponses.map((metric) => ({ metric, code: "CONSOLE_RESPONSE_INVALID" })));
    return { ...normalized, errors };
  }
  async queryConsoleMetrics(target: ConsoleSourceTarget, start: string, end: string) { return (await this.queryListing(target, start, end)).days; }
}
