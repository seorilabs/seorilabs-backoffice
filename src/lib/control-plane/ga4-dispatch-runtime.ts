import { readFile } from "node:fs/promises";

import { Prisma } from "@prisma/client";
import { z } from "zod";

import { getFleetScopedGithubTokenIssuer, type Octokit } from "@/lib/github/app";
import { withFleetScopedGithubClient } from "@/lib/github/scoped-installation-client";
import { prisma } from "@/lib/prisma";

import { ga4Slot, ga4Targets, matchesGa4Run, reconcileGa4, type Ga4Result, type Ga4Target } from "./ga4-dispatch";

const owner = "seorilabs";
const workflowFile = "ga4-aggregate.yml";
const ref = "main";
const configSchema = z.object({
  daily: z.boolean().optional(),
  manualDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).optional(),
  pilotAt: z.string().datetime({ offset: true }).optional(),
  repositoryId: z.number().int().positive().safe().optional(),
  workflowId: z.number().int().positive().safe().optional(),
}).strict();
type Ga4TargetIds = { repositoryId: number; workflowId: number };

async function readConfig(repo: Ga4Target) {
  try {
    return configSchema.parse(JSON.parse(await readFile(ga4Targets[repo].configPath, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error("GA4_CONFIG_INVALID");
  }
}

async function github<T>(repo: Ga4Target, target: Ga4TargetIds, execute: (client: Octokit) => Promise<T>) {
  const { issuer, installationId } = await getFleetScopedGithubTokenIssuer({
    disableAutomaticRetries: true,
    requestFetch: (input, init) => {
      const timeout = AbortSignal.timeout(7_000);
      const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
      return fetch(input, { ...init, signal });
    },
  });
  return withFleetScopedGithubClient({
    issuer,
    installationId,
    capability: "github.workflow-dispatch.write",
    repositoryId: String(target.repositoryId),
    repositoryFullName: owner + "/" + repo,
    execute,
  });
}

async function readRun(repo: Ga4Target, target: Ga4TargetIds, key: string, runId?: number): Promise<Ga4Result | null> {
  return github(repo, target, async (client) => {
    const runs = runId
      ? [(await client.rest.actions.getWorkflowRun({ owner, repo, run_id: runId })).data]
      : (await client.rest.actions.listWorkflowRuns({
          owner, repo, workflow_id: workflowFile, event: "workflow_dispatch", branch: ref, per_page: 30,
        })).data.workflow_runs;
    const matches = runs.filter((run) => matchesGa4Run(repo, target.workflowId, key, run));
    if (matches.length > 1) {
      return { status: "failed", runId: matches[0].id, reason: "duplicate_runs" };
    }
    const run = matches[0];
    if (!run) return null;
    if (run.status !== "completed") return { status: "dispatched", runId: run.id };
    if (run.conclusion !== "success") return { status: "failed", runId: run.id };
    const artifacts = await client.rest.actions.listWorkflowRunArtifacts({ owner, repo, run_id: run.id });
    const artifact = artifacts.data.artifacts.find((item) => (
      item.name === repo + "-ga4"
      && !item.expired
      && item.workflow_run?.id === run.id
      && item.workflow_run.repository_id === target.repositoryId
      && item.workflow_run.head_sha === run.head_sha
    ));
    return artifact
      ? { status: "completed", runId: run.id, artifactId: artifact.id }
      : { status: "dispatched", runId: run.id };
  });
}

async function createRun(repo: Ga4Target, target: Ga4TargetIds, key: string) {
  return github(repo, target, async (client) => {
    const workflow = await client.rest.actions.getWorkflow({ owner, repo, workflow_id: workflowFile });
    if (workflow.data.id !== target.workflowId || workflow.data.path !== ".github/workflows/" + workflowFile) {
      throw Error("GA4_WORKFLOW_SCOPE_INVALID");
    }
    const response = await client.request("POST /repos/{owner}/{repo}/actions/workflows/{workflow_id}/dispatches", {
      owner, repo, workflow_id: workflowFile, ref, inputs: { dispatch_key: key },
      return_run_details: true,
    });
    const runId = (response.data as { workflow_run_id?: unknown } | undefined)?.workflow_run_id;
    if (typeof runId !== "number" || !Number.isSafeInteger(runId) || runId <= 0) {
      throw Error("GA4_RUN_ID_UNAVAILABLE");
    }
    return runId;
  });
}

export async function runGa4Dispatch(repo: Ga4Target, now: Date, manual: boolean) {
  const config = await readConfig(repo);
  const slot = ga4Slot(repo, config, now, manual);
  if (!slot) return { status: "outside_window" } as const;
  if (!config.repositoryId || !config.workflowId) throw Error("GA4_TARGET_NOT_CONFIGURED");
  const target = { repositoryId: config.repositoryId, workflowId: config.workflowId };
  const definitionKey = repo + "-ga4-vzyx";

  const definition = await prisma.automationDefinition.upsert({
    where: { key: definitionKey },
    create: { key: definitionKey, template: definitionKey, enabled: false },
    update: {},
    select: { id: true, template: true, enabled: true, schedule: true, agentKind: true },
  });
  if (definition.template !== definitionKey || definition.enabled || definition.schedule || definition.agentKind) {
    throw Error("GA4_DEFINITION_SCOPE_INVALID");
  }
  const idempotencyKey = "ga4-dispatch:" + target.repositoryId + ":" + slot.key;
  const result = await reconcileGa4(repo, slot, {
    async reserve() {
      const initial = { status: "dispatching" } as const;
      try {
        await prisma.automationOccurrence.create({
          data: {
            definitionId: definition.id,
            idempotencyKey,
            triggerKey: idempotencyKey,
            triggerKind: "JOMUL_GA4_DISPATCH",
            scheduledFor: slot.scheduledFor,
            status: "RUNNING",
            result: initial,
          },
        });
        return { created: true, previous: initial };
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
        const existing = await prisma.automationOccurrence.findUniqueOrThrow({
          where: { idempotencyKey }, select: { definitionId: true, result: true },
        });
        if (existing.definitionId !== definition.id || !existing.result) throw Error("GA4_OCCURRENCE_SCOPE_INVALID");
        return { created: false, previous: existing.result as Ga4Result };
      }
    },
    async dispatch() { return createRun(repo, target, slot.key); },
    async readback(runId) { return readRun(repo, target, slot.key, runId); },
    async save(result) {
      const terminal = result.status === "completed" || result.status === "failed";
      await prisma.automationOccurrence.updateMany({
        where: { idempotencyKey, definitionId: definition.id, status: "RUNNING" },
        data: {
          result,
          ...(terminal ? { status: result.status === "completed" ? "COMPLETED" : "FAILED", completedAt: now } : {}),
        },
      });
    },
  });
  return { ...result, key: slot.key, scheduledFor: slot.scheduledFor.toISOString() };
}
