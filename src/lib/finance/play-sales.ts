import { Prisma } from "@prisma/client";
import { strFromU8, unzipSync } from "fflate";
import { env } from "@/lib/env";
import { prisma } from "@/lib/prisma";
import { metricDayOf, parseMetricDay } from "@/lib/analytics/metric-day";
import { parseReportFile } from "@/lib/analytics/report-files";
import { revenueWindow } from "./revenue";

export const PLAY_SALES_SOURCE = "play-sales";
/**
 * 유료 앱과 인앱결제를 파는 Play 개발자 계정의 공개 ID. 앱이 아니라 계정 단위로 읽어서
 * 새 유료 앱은 따로 연결하지 않아도 포함된다. 무료 앱만 두는 계정은 넣지 않는다.
 */
export const PLAY_SALES_ACCOUNTS: readonly string[] = ["7593567020638200144", "5340180901630471060"];

export interface PlaySale { day: string; packageName: string; title: string; kind: "app" | "iap"; sku: string; currency: string; units: number; amount: string }
export interface PlaySalesCoverage extends Prisma.InputJsonObject {
  files: Array<{ month: string; generation: string | null; updatedAt: string | null }>;
  sales: Array<PlaySale & Prisma.InputJsonObject>;
}

const MAX_BYTES = 32 * 1024 * 1024;
const kinds: Record<string, PlaySale["kind"]> = { "paid app": "app", "one-time product": "iap", subscription: "iap" };
/** 환불 행의 부호는 문서에 없어 상태로 판단한다. 부분 환불은 판매 건수를 되돌리지 않는다. */
const statuses: Record<string, { sign: 1 | -1; units: number }> = {
  charged: { sign: 1, units: 1 }, refund: { sign: -1, units: -1 }, refunded: { sign: -1, units: -1 },
  "partial refund": { sign: -1, units: 0 }, "partially refunded": { sign: -1, units: 0 },
};
const columns = ["Order Charged Date", "Financial Status", "Product Title", "Package ID", "Product Type", "SKU ID", "Currency of Sale", "Charged Amount"] as const;

/** 주문번호와 구매자 위치는 읽고 버린다. 처음 보는 형식은 추정하지 않고 실패시킨다. */
export function parsePlaySalesArchive(bytes: Buffer): PlaySale[] {
  let entries: Uint8Array[];
  try {
    entries = Object.values(unzipSync(bytes, { filter: (file) => {
      if (file.originalSize > MAX_BYTES) throw new Error("PLAY_SALES_ARCHIVE_INVALID");
      return file.name.endsWith(".csv");
    } }));
  } catch { throw new Error("PLAY_SALES_ARCHIVE_INVALID"); }
  if (entries.length !== 1) throw new Error("PLAY_SALES_ARCHIVE_INVALID");
  const header = strFromU8(entries[0].subarray(0, 4096)).split(/\r?\n/, 1)[0];
  if (columns.some((column) => !header.includes(column))) throw new Error("PLAY_SALES_FIELD_MISSING");
  const sales = new Map<string, PlaySale>();
  for (const row of parseReportFile(Buffer.from(entries[0]), ",")) {
    const day = parseMetricDay(row["Order Charged Date"]), status = statuses[row["Financial Status"].trim().toLowerCase()], kind = kinds[row["Product Type"].trim().toLowerCase()];
    const currency = row["Currency of Sale"].trim(), packageName = row["Package ID"].trim(), sku = row["SKU ID"].trim() || packageName;
    if (!day || !packageName || !/^[A-Z]{3}$/.test(currency)) throw new Error("PLAY_SALES_ROW_INVALID");
    if (!status) throw new Error("PLAY_SALES_STATUS_UNKNOWN");
    if (!kind) throw new Error("PLAY_SALES_PRODUCT_TYPE_UNKNOWN");
    const raw = row["Charged Amount"].trim();
    if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(raw)) throw new Error("PLAY_SALES_AMOUNT_INVALID");
    const amount = new Prisma.Decimal(raw.replaceAll(",", "")).abs().times(status.sign);
    const key = JSON.stringify([day, packageName, kind, sku, currency]), prior = sales.get(key);
    sales.set(key, { day, packageName, title: row["Product Title"].trim(), kind, sku, currency, units: (prior?.units ?? 0) + status.units, amount: amount.plus(prior?.amount ?? 0).toFixed() });
  }
  return [...sales.values()];
}

const landedStates = ["observed", "empty", "not_landed"];
/** 계정별 마지막 시도와, 실패했을 때 대신 쓸 마지막 확인 자료. */
export async function latestPlaySales(asOf: Date, db: Prisma.TransactionClient = prisma) {
  return Promise.all(PLAY_SALES_ACCOUNTS.map(async (account) => {
    const read = (statuses?: string[]) => db.sourceCollectionRun.findFirst({ where: { source: PLAY_SALES_SOURCE, target: account, startedAt: { lte: asOf }, ...(statuses ? { status: { in: statuses } } : {}) }, orderBy: { startedAt: "desc" }, select: { id: true, status: true, startedAt: true, errorCode: true, coverage: true } });
    const latest = await read(), ok = latest !== null && landedStates.includes(latest.status);
    const usable = ok || latest === null ? latest : await read(landedStates);
    return { account, latest, ok, coverage: (usable?.coverage ?? null) as unknown as PlaySalesCoverage | null };
  }));
}

export interface PlaySalesRun { account: string; status: "observed" | "empty" | "not_landed" | "needs_input" | "failed"; startedAt: Date; errorCode?: string; coverage?: PlaySalesCoverage }
export interface PlaySalesPorts {
  /** 파일이 아직 없으면 null. */
  read(account: string, month: string): Promise<{ bytes: Buffer; generation: string; updatedAt: string } | null>;
  save(run: PlaySalesRun): Promise<unknown>;
}

/** 저장소 자체가 없을 때도 404다. 파일이 없다는 응답만 인정하고 나머지는 실패로 알려야 판매가 조용히 빠지지 않는다. */
export function isMissingSalesFile(error: unknown): boolean {
  return (error as { code?: unknown }).code === 404 && /no such object/i.test(error instanceof Error ? error.message : "");
}

async function readSalesFile(account: string, month: string) {
  const json = env.googlePlayServiceAccountJson();
  if (!json) throw new Error("PLAY_SALES_PERMISSION_REQUIRED");
  const { Storage } = await import("@google-cloud/storage");
  const bucket = new Storage({ credentials: JSON.parse(json) }).bucket(`pubsite_prod_${account}`);
  const path = `sales/salesreport_${month.replace("-", "")}.zip`;
  let metadata;
  try { [metadata] = await bucket.file(path).getMetadata(); }
  catch (error) { if (isMissingSalesFile(error)) return null; throw (error as { code?: unknown }).code === 404 ? new Error("PLAY_SALES_BUCKET_NOT_FOUND") : error; }
  if (!metadata.generation || !metadata.updated || Number(metadata.size) > MAX_BYTES) throw new Error("PLAY_SALES_ARCHIVE_INVALID");
  // 읽는 사이 파일이 바뀌어도 확인한 세대만 받는다.
  const [bytes] = await bucket.file(path, { generation: metadata.generation }).download({ validation: "crc32c" });
  return { bytes, generation: String(metadata.generation), updatedAt: metadata.updated };
}
const databasePorts: PlaySalesPorts = {
  read: readSalesFile,
  save: ({ account, coverage, ...run }) => prisma.sourceCollectionRun.create({ data: { ...run, source: PLAY_SALES_SOURCE, target: account, completedAt: new Date(), ...(coverage ? { coverage } : {}) } }),
};

function failure(error: unknown): Pick<PlaySalesRun, "status" | "errorCode"> {
  const code = (error as { code?: unknown }).code, message = error instanceof Error ? error.message : "";
  if (code === 401 || code === 403 || message === "PLAY_SALES_PERMISSION_REQUIRED") return { status: "needs_input", errorCode: "PLAY_SALES_PERMISSION_REQUIRED" };
  return { status: "failed", errorCode: /^(PLAY_SALES|REPORT)_[A-Z_]+$/.test(message) ? message : "PLAY_SALES_READ_FAILED" };
}

/** 수익 보고와 같은 두 달을 읽는다. 구간이 어긋나면 빠진 달이 환불처럼 보인다. */
export async function collectPlaySales(now = new Date(), accounts: readonly string[] = PLAY_SALES_ACCOUNTS, ports: PlaySalesPorts = databasePorts) {
  const { from, month } = revenueWindow(metricDayOf(now));
  const results: Array<{ account: string; status: PlaySalesRun["status"]; rows: number; errorCode: string | null }> = [];
  for (const account of accounts) {
    let run: PlaySalesRun;
    try {
      const coverage: PlaySalesCoverage = { files: [], sales: [] };
      for (const target of [from.slice(0, 7), month]) {
        const file = await ports.read(account, target);
        coverage.files.push({ month: target, generation: file?.generation ?? null, updatedAt: file?.updatedAt ?? null });
        if (file) coverage.sales.push(...parsePlaySalesArchive(file.bytes).map((sale) => ({ ...sale })));
      }
      const landed = coverage.files.some((file) => file.generation !== null);
      run = { account, status: !landed ? "not_landed" : coverage.sales.length ? "observed" : "empty", startedAt: now, coverage };
    } catch (error) { run = { account, startedAt: now, ...failure(error) }; }
    await ports.save(run);
    results.push({ account, status: run.status, rows: run.coverage?.sales.length ?? 0, errorCode: run.errorCode ?? null });
  }
  return results;
}
