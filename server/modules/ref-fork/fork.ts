import crypto from "node:crypto";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type {
  PluginHandlerContext,
  PluginSettings,
} from "@getpaseo/plugin/server";
type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };
import {
  LINEAGE_CARD_KIND,
  LINEAGE_CARD_VERSION,
  REF_FORK_LABEL_KEY,
  REF_FORK_METADATA_KEY,
  lineageCardDataSchema,
  type clearLastSelectionRpc,
  type copyTurnRefRpc,
  type createRefForkRpc,
  type inspectTurnsRpc,
  type LastForkSelection,
  type readSnapshotPreviewRpc,
  type RefForkAncestor,
  type RefForkLineage,
} from "../../../shared/modules/ref-fork/contracts";
import {
  DEFAULT_REF_FORK_SETTINGS,
  type RefForkSettings,
  type refForkSettingsSchema,
} from "../../../shared/modules/ref-fork/settings";
import {
  buildCopyTurnRefText,
  buildHandoffPrompt,
  buildStandbySystemContext,
} from "./prompt";
import {
  buildProjectOptions,
  checkDirectoryState,
  findGitRepoRoot,
  resolveImplicitWorktreeTarget,
  resolveProjectDisplayName,
} from "./projects";
import {
  clearLastSelection,
  loadLastSelection,
  loadSnapshotById,
  resolveIndexPathIfExists,
  resolveTranscriptPathIfExists,
  saveLastSelection,
  saveSnapshot,
  saveStandbyContext,
} from "./storage";
import {
  fetchAllTimelineEntries,
  fetchTimelineHistory,
  type RawTimelineEntry,
  type TimelineAgentSnapshot,
  groupEntriesIntoTurns,
  sliceTurnsByCutoff,
  toTurnSummary,
  type StoredSnapshot,
} from "./timeline";
import { parseLineage } from "./tools";

type SettingsHandle = PluginSettings<typeof refForkSettingsSchema>;

const MAX_ANCESTORS = 5;

async function readSettings(settings: SettingsHandle): Promise<RefForkSettings> {
  try {
    const state = await settings.read();
    if (state.status === "ready") return state.values;
  } catch {
    // Fallback to defaults.
  }
  return DEFAULT_REF_FORK_SETTINGS;
}

function makeForkId(): string {
  return `rf_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
}

function makeCopyRefId(
  agentId: string,
  cutoffTurnIndex: number,
  cutoffSeq: number | null,
): string {
  const safeAgent = agentId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 12) || "agent";
  return `ref_${safeAgent}_t${cutoffTurnIndex}_s${cutoffSeq ?? 0}`;
}

function stripRefForkPrefix(title: string): string {
  return title.replace(/^(?:\[RefFork(?:\s+#\d+)?\]\s*)+/i, "").trim();
}

function summarizeInstructionForTitle(raw: string | undefined): string {
  if (!raw) return "";
  const singleLine = raw.replace(/\s+/g, " ").trim();
  if (!singleLine) return "";
  return singleLine.length > 56 ? `${singleLine.slice(0, 55).trimEnd()}…` : singleLine;
}

function slugifyBranch(title: string): string {
  const clean = stripRefForkPrefix(title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28)
    .replace(/-+$/g, "");
  const suffix = crypto.randomBytes(2).toString("hex");
  return `rfork/${clean || "session"}-${suffix}`;
}

function normalizeBranchInput(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9/-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/\/{2,}/g, "/")
    .replace(/^[-/]+|[-/]+$/g, "")
    .slice(0, 100)
    .replace(/[-/]+$/g, "");
}

async function resolveTargetProject(
  paseo: PluginHandlerContext["paseo"],
  projectId: string,
): Promise<{
  projectId: string;
  name: string;
  directory: string;
  projectKind: "directory" | "git" | "non_git";
}> {
  let projectsListError: unknown = null;
  const [projectsRes, workspacesRes] = await Promise.all([
    paseo.projects.list().catch((err: unknown) => {
      projectsListError = err;
      return null;
    }),
    paseo.workspaces.list({ page: { limit: 200 } }).catch(() => null),
  ]);
  const matched =
    (projectsRes?.projects ?? []).find((p) => p.projectId === projectId) ??
    (workspacesRes?.entries ?? []).find(
      (ws): ws is typeof ws & { projectId: string; projectRootPath: string; projectKind: "directory" | "git" | "non_git"; projectDisplayName: string } =>
        !ws.archivingAt &&
        ws.projectId === projectId &&
        typeof ws.projectRootPath === "string" &&
        ws.projectKind !== null &&
        typeof ws.projectDisplayName === "string",
    );
  if (!matched) {
    if (projectsListError) {
      const msg =
        projectsListError instanceof Error
          ? projectsListError.message
          : String(projectsListError);
      throw new Error(`Failed to query registered projects from daemon: ${msg}`);
    }
    throw new Error(`Target project not found: ${projectId}`);
  }
  const dirState = await checkDirectoryState(matched.projectRootPath);
  if (dirState.status === "missing") {
    throw new Error(
      `Target project directory does not exist on disk: "${matched.projectRootPath}"`,
    );
  }
  if (dirState.status === "error") {
    throw new Error(
      `Cannot access target project directory "${matched.projectRootPath}": ${dirState.message}`,
    );
  }
  return {
    projectId: matched.projectId,
    name: resolveProjectDisplayName(matched),
    directory: matched.projectRootPath,
    projectKind: matched.projectKind,
  };
}

type PaseoApi = PluginHandlerContext["paseo"];
type ResolvedSourceSession =
  | { kind: "direct"; agent: TimelineAgentSnapshot; projectlessSourceWorkspace: false }
  | {
      kind: "timeline_fallback";
      agent: TimelineAgentSnapshot;
      entries: RawTimelineEntry[];
      projectlessSourceWorkspace: boolean;
    };

async function resolveSourceSession(
  paseo: PaseoApi,
  agentId: string,
): Promise<ResolvedSourceSession | null> {
  const refreshed = await paseo.agents.ref(agentId).refresh();
  if (refreshed) {
    return { kind: "direct", agent: refreshed.agent, projectlessSourceWorkspace: false };
  }

  // Paseo hides projectless workspaces from plugins but still returns their agents on timeline pages.
  try {
    const history = await fetchTimelineHistory(paseo, agentId);
    if (!history.agent) return null;
    return {
      kind: "timeline_fallback",
      agent: history.agent,
      entries: history.entries,
      projectlessSourceWorkspace: Boolean(history.agent.workspaceId),
    };
  } catch {
    return null;
  }
}

async function sourceEntries(paseo: PaseoApi, agentId: string, source: ResolvedSourceSession) {
  return source.kind === "timeline_fallback" ? source.entries : fetchAllTimelineEntries(paseo, agentId);
}

export function selectApplicableProfiles<T extends { id: string; provider: string }>(
  rawProfiles: readonly T[],
  readyProviderIds: ReadonlySet<string> | null,
): T[] {
  const seenIds = new Set<string>();
  const result: T[] = [];
  for (const profile of rawProfiles) {
    if (seenIds.has(profile.id)) continue;
    if (readyProviderIds && !readyProviderIds.has(profile.provider)) continue;
    seenIds.add(profile.id);
    result.push(profile);
  }
  return result;
}

export async function handleInspectTurns(
  input: RpcInput<typeof inspectTurnsRpc>,
  context: PluginHandlerContext,
): Promise<RpcOutput<typeof inspectTurnsRpc>> {
  const { paseo } = context;
  const resolved = await resolveSourceSession(paseo, input.agentId);
  if (!resolved) {
    throw new Error(`Agent not found: ${input.agentId}`);
  }

  const { agent } = resolved;
  let projectsError: string | null = null;
  const [entries, configResult, providerSnap, workspacesRes, projectsRes, lastSelection] =
    await Promise.all([
      sourceEntries(paseo, input.agentId, resolved),
      paseo.config.get().catch(() => null),
      paseo.providers.snapshot({ cwd: agent.cwd }).catch(() => null),
      paseo.workspaces
        .list({
          page: { limit: 200 },
          sort: [{ key: "activity_at", direction: "desc" }],
        })
        .catch(() => null),
      paseo.projects.list().catch((err: unknown) => {
        projectsError = err instanceof Error ? err.message : String(err);
        return null;
      }),
      loadLastSelection().catch(() => null),
    ]);

  const turns = groupEntriesIntoTurns(entries).map(toTurnSummary);
  const gitRepoRoot = await findGitRepoRoot(agent.cwd);
  const isGitRepo = Boolean(gitRepoRoot);

  const rawWorkspaces = (workspacesRes?.entries ?? []).filter(
    (ws) => !ws.archivingAt && !ws.background,
  );
  let currentWorkspace = agent.workspaceId
    ? rawWorkspaces.find((ws) => ws.id === agent.workspaceId) ?? null
    : null;
  if (!currentWorkspace && agent.workspaceId && !resolved.projectlessSourceWorkspace) {
    const fetchedCurrent = await paseo.workspaces
      .ref(agent.workspaceId)
      .refresh()
      .catch(() => null);
    if (fetchedCurrent && !fetchedCurrent.archivingAt) {
      currentWorkspace = fetchedCurrent;
    }
  }

  const workspaces = rawWorkspaces
    .map((ws) => ({
      id: ws.id,
      name: ws.name || ws.projectDisplayName || ws.id,
      projectDisplayName: ws.projectDisplayName || ws.name || ws.id,
      directory: ws.workspaceDirectory ?? ws.projectRootPath,
      workspaceKind: ws.workspaceKind,
      isCurrent: Boolean(agent.workspaceId && ws.id === agent.workspaceId),
    }))
    .sort((a, b) => Number(a.isCurrent) - Number(b.isCurrent));

  const projectWorkspaces = (
    currentWorkspace && !rawWorkspaces.some((w) => w.id === currentWorkspace.id)
      ? [currentWorkspace, ...rawWorkspaces]
      : rawWorkspaces
  )
    .filter(
      (ws): ws is typeof ws & { projectId: string; projectRootPath: string; projectKind: "directory" | "git" | "non_git" } =>
        typeof ws.projectId === "string" &&
        typeof ws.projectRootPath === "string" &&
        ws.projectKind !== null,
    )
    .map((ws) => ({
      id: ws.id,
      projectId: ws.projectId,
      projectDisplayName: ws.projectDisplayName ?? ws.name ?? ws.projectId,
      projectCustomName: ws.projectCustomName,
      projectRootPath: ws.projectRootPath,
      projectKind: ws.projectKind,
      workspaceDirectory: ws.workspaceDirectory,
      workspaceKind: ws.workspaceKind,
    }));

  const projects = await buildProjectOptions({
    rawProjects: projectsRes?.projects ?? [],
    rawWorkspaces: projectWorkspaces,
    currentProjectId: currentWorkspace?.projectId ?? null,
    agentCwd: agent.cwd,
    gitRepoRoot,
  });

  const providers = (providerSnap?.entries ?? [])
    .filter((entry) => entry.enabled && entry.status === "ready")
    .map((entry) => ({
      provider: entry.provider,
      label: entry.label ?? entry.provider,
      status: entry.status,
      defaultModeId: entry.defaultModeId ?? null,
      models: (entry.models ?? [])
        .filter((m) => m.isSelectable !== false)
        .map((m) => {
          const thinkingOptions = (m.thinkingOptions ?? []).map((opt) => ({
            id: opt.id,
            label: opt.label,
            isDefault: Boolean(opt.isDefault),
          }));
          const defaultThinkingOptionId =
            m.defaultThinkingOptionId ??
            thinkingOptions.find((opt) => opt.isDefault)?.id ??
            null;
          return {
            id: m.id,
            label: m.label,
            isDefault: Boolean(m.isDefault),
            ...(thinkingOptions.length > 0 ? { thinkingOptions } : {}),
            ...(defaultThinkingOptionId ? { defaultThinkingOptionId } : {}),
          };
        }),
      modes: (entry.modes ?? []).map((m) => ({
        id: m.id,
        label: m.label,
      })),
    }));

  const readyProviderIds =
    providers.length > 0 ? new Set(providers.map((p) => p.provider)) : null;

  const profiles = selectApplicableProfiles(
    configResult?.config.agentProfiles ?? [],
    readyProviderIds,
  ).map((p) => ({
    id: p.id,
    name: p.name,
    provider: p.provider,
    model: p.model ?? null,
    modeId: p.modeId ?? null,
    thinkingOptionId: p.thinkingOptionId ?? null,
    notes: p.notes ?? null,
  }));

  return {
    agentId: agent.id,
    workspaceId: agent.workspaceId ?? null,
    projectlessSourceWorkspace: resolved.projectlessSourceWorkspace,
    title: agent.title?.trim() || `${agent.provider} session`,
    cwd: agent.cwd,
    isGitRepo,
    projects,
    projectsError,
    workspaces,
    provider: agent.provider,
    model: agent.model ?? null,
    thinkingOptionId: agent.thinkingOptionId ?? null,
    turns,
    profiles,
    providers,
    lastSelection,
  };
}

export async function handleCreateRefFork(
  input: RpcInput<typeof createRefForkRpc>,
  context: PluginHandlerContext,
  settingsHandle: SettingsHandle,
): Promise<RpcOutput<typeof createRefForkRpc>> {
  const { paseo } = context;
  const settings = await readSettings(settingsHandle);

  const resolved = await resolveSourceSession(paseo, input.sourceAgentId);
  if (!resolved) {
    throw new Error(`Source agent not found: ${input.sourceAgentId}`);
  }
  const workspaceMode = input.workspaceMode ?? settings.defaultWorkspaceMode;
  if (workspaceMode === "same" && resolved.projectlessSourceWorkspace) {
    throw new Error(
      "Cannot fork into the current workspace because it is a projectless workspace unavailable to Paseo plugins. Choose an existing workspace, a new local workspace, or a Git worktree (or bind this directory as a Paseo project).",
    );
  }
  const sourceAgent = resolved.agent;
  const sourceTitle = sourceAgent.title?.trim() || `${sourceAgent.provider} session`;
  const sourceProviderLabel = sourceAgent.model
    ? `${sourceAgent.provider}/${sourceAgent.model}`
    : sourceAgent.provider;

  // 1. Fetch & snapshot parent turns up to the requested cutoff.
  const entries = await sourceEntries(paseo, input.sourceAgentId, resolved);
  const allTurns = groupEntriesIntoTurns(entries);
  const { selectedTurns, cutoffTurnIndex, cutoffSeq } = sliceTurnsByCutoff(allTurns, {
    cutoffTurnIndex: input.cutoffTurnIndex,
    cutoffSeq: input.cutoffSeq,
  });

  const forkId = makeForkId();
  const forkedAt = new Date().toISOString();

  const snapshot: StoredSnapshot = {
    version: 1,
    forkId,
    sourceAgentId: sourceAgent.id,
    sourceWorkspaceId: sourceAgent.workspaceId ?? null,
    sourceTitle,
    sourceProvider: sourceProviderLabel,
    sourceCwd: sourceAgent.cwd,
    cutoffSeq,
    cutoffTurnIndex,
    totalSourceTurns: allTurns.length,
    forkedAt,
    turns: selectedTurns,
  };

  // 2. Resolve parent lineage first so exported index.md can link earlier ancestors too.
  const parentLineage = parseLineage(sourceAgent.metadata);
  const priorAncestors = (parentLineage?.ancestors ?? []).slice(0, MAX_ANCESTORS - 1);

  const memoryAccessMode = input.memoryAccessMode ?? settings.memoryAccessMode;
  const shouldExportFiles = settings.exportTranscriptFile || memoryAccessMode === "file-only";

  const { snapshotPath, transcriptPath, indexPath } = await saveSnapshot(
    snapshot,
    shouldExportFiles,
    priorAncestors.map((a) => ({
      sourceTitle: a.sourceTitle,
      cutoffTurnIndex: a.cutoffTurnIndex,
      indexPath: a.indexPath ?? null,
      transcriptPath: a.transcriptPath,
    })),
  );

  const newAncestor: RefForkAncestor = {
    forkId,
    sourceAgentId: sourceAgent.id,
    sourceWorkspaceId: sourceAgent.workspaceId ?? null,
    sourceTitle,
    sourceProvider: sourceProviderLabel,
    cutoffTurnIndex,
    totalSourceTurns: allTurns.length,
    snapshotPath,
    transcriptPath,
    indexPath,
    forkedAt,
  };
  const lineage: RefForkLineage = {
    version: 1,
    ancestors: [newAncestor, ...priorAncestors],
    memoryAccessMode,
  };

  // 3. Resolve target agent configuration (Profile > Explicit provider > Source agent default).
  const intent = input.intent ?? settings.defaultIntent;
  const contextMode = input.contextMode ?? settings.defaultContextMode;

  let targetProvider = input.provider?.trim() || sourceProviderLabel;
  let targetModeId = input.modeId?.trim() || undefined;
  let targetThinkingOptionId = input.thinkingOptionId?.trim() || undefined;
  let targetOptions: Record<string, unknown> | undefined;
  let targetSystemPrompt: string | undefined;

  const requestedProfileId = input.profileId?.trim() || undefined;
  const requestedProfileHint = input.profileHint?.trim() || undefined;

  if (requestedProfileId || requestedProfileHint) {
    const configRes = await paseo.config.get();
    const profiles = configRes.config.agentProfiles ?? [];
    const profile = requestedProfileId
      ? profiles.find((p) => p.id === requestedProfileId)
      : profiles.find(
          (p) =>
            p.id.toLowerCase() === requestedProfileHint!.toLowerCase() ||
            p.name.toLowerCase() === requestedProfileHint!.toLowerCase(),
        );
    if (!profile) {
      throw new Error(`Agent profile not found: ${requestedProfileId ?? requestedProfileHint}`);
    }
    targetProvider = profile.model ? `${profile.provider}/${profile.model}` : profile.provider;
    targetModeId = input.modeId?.trim() || profile.modeId || undefined;
    targetThinkingOptionId =
      input.thinkingOptionId?.trim() || profile.thinkingOptionId || undefined;
    const mergedOpts = {
      ...(profile.featureValues ?? {}),
      ...(profile.options ?? {}),
    };
    if (Object.keys(mergedOpts).length > 0) {
      targetOptions = mergedOpts;
    }
    if (profile.systemPrompt) {
      targetSystemPrompt = profile.systemPrompt;
    }
  } else if (!input.provider?.trim()) {
    // Same model/provider as source: preserve mode, thinking option, and provider options.
    if (!targetModeId && sourceAgent.currentModeId) {
      targetModeId = sourceAgent.currentModeId;
    }
    if (!targetThinkingOptionId && sourceAgent.thinkingOptionId) {
      targetThinkingOptionId = sourceAgent.thinkingOptionId;
    }
    if (sourceAgent.options && Object.keys(sourceAgent.options).length > 0) {
      targetOptions = { ...sourceAgent.options };
    }
  }

  // 4. Resolve or create target workspace.
  const baseTitle = stripRefForkPrefix(sourceTitle) || sourceTitle;
  const instructionTitle = summarizeInstructionForTitle(input.instruction);
  const autoTitleBody = instructionTitle || baseTitle;
  const forkTitle =
    input.title?.trim() ||
    (cutoffTurnIndex > 0 && cutoffTurnIndex < allTurns.length
      ? `[RefFork #${cutoffTurnIndex}] ${autoTitleBody}`
      : `[RefFork] ${autoTitleBody}`);

  let targetWorkspaceId = sourceAgent.workspaceId ?? null;
  let targetCwd = sourceAgent.cwd;

  if (workspaceMode === "existing") {
    const requestedWorkspaceId = input.targetWorkspaceId?.trim();
    if (!requestedWorkspaceId) {
      throw new Error(
        "Target workspace is required when forking into an existing workspace.",
      );
    }
    const existingWorkspace = await paseo.workspaces.ref(requestedWorkspaceId).refresh();
    if (!existingWorkspace || existingWorkspace.archivingAt) {
      throw new Error(`Target workspace not found or archived: ${requestedWorkspaceId}`);
    }
    targetWorkspaceId = existingWorkspace.id;
    targetCwd =
      existingWorkspace.workspaceDirectory ?? existingWorkspace.projectRootPath ?? sourceAgent.cwd;
  } else if (workspaceMode === "local") {
    const requestedProjectId = input.targetProjectId?.trim();
    if (!requestedProjectId) {
      throw new Error("Target project is required when creating a new local workspace.");
    }
    const targetProject = await resolveTargetProject(paseo, requestedProjectId);
    const localTitle = input.localWorkspaceTitle?.trim() || forkTitle;
    const workspace = await paseo.workspaces.create({
      title: localTitle,
      source: {
        kind: "directory",
        path: targetProject.directory,
        projectId: targetProject.projectId,
      },
    });
    targetWorkspaceId = workspace.id;
    targetCwd = workspace.directory ?? targetProject.directory;
  } else if (workspaceMode === "worktree") {
    const requestedProjectId = input.targetProjectId?.trim();
    let worktreeCwd = sourceAgent.cwd;
    let worktreeProjectId: string | undefined;

    if (requestedProjectId) {
      const targetProject = await resolveTargetProject(paseo, requestedProjectId);
      const repoRoot = await findGitRepoRoot(targetProject.directory);
      if (!repoRoot) {
        throw new Error(
          `Cannot create Git worktree: project "${targetProject.name}" ("${targetProject.directory}") is not a valid Git repository.`,
        );
      }
      worktreeCwd = targetProject.directory;
      worktreeProjectId = targetProject.projectId;
    } else {
      const sourceWorkspace = !resolved.projectlessSourceWorkspace && sourceAgent.workspaceId
        ? await paseo.workspaces
            .ref(sourceAgent.workspaceId)
            .refresh()
            .catch(() => null)
        : null;
      const implicitTarget = await resolveImplicitWorktreeTarget({
        sourceAgentCwd: sourceAgent.cwd,
        sourceWorkspace:
          sourceWorkspace &&
          !sourceWorkspace.archivingAt &&
          sourceWorkspace.projectId &&
          sourceWorkspace.projectRootPath
            ? {
                projectId: sourceWorkspace.projectId,
                projectRootPath: sourceWorkspace.projectRootPath,
                workspaceDirectory: sourceWorkspace.workspaceDirectory,
              }
            : null,
      });
      if (!implicitTarget) {
        throw new Error(
          `Cannot create Git worktree: "${sourceAgent.cwd}" is not inside a Git repository. Open /rfork to select a Git project or use "New tab in current Workspace".`,
        );
      }
      worktreeCwd = implicitTarget.cwd;
      worktreeProjectId = implicitTarget.projectId;
    }

    const rawBranch = input.worktreeBranchName?.trim();
    const branchName = rawBranch
      ? normalizeBranchInput(rawBranch) || slugifyBranch(baseTitle)
      : slugifyBranch(baseTitle);
    const baseBranch = input.worktreeBaseBranch?.trim() || undefined;
    const workspace = await paseo.workspaces.create({
      title: forkTitle,
      source: {
        kind: "worktree",
        cwd: worktreeCwd,
        ...(worktreeProjectId ? { projectId: worktreeProjectId } : {}),
        action: "branch-off",
        branchName,
        ...(baseBranch ? { baseBranch } : {}),
      },
    });
    targetWorkspaceId = workspace.id;
    targetCwd = workspace.directory ?? worktreeCwd;
  }

  // 5. Prepare handoff context:
  //    - standby: persist system-prompt handoff context for `agent.open.before` and do NOT send an initial turn.
  //    - continue: build the initial user prompt to send after appending the lineage card.
  const isStandby = intent === "standby";
  let initialPrompt: string | null = null;

  if (isStandby) {
    const standbyContext = buildStandbySystemContext({
      snapshot,
      targetCwd,
      transcriptPath,
      indexPath,
      memoryAccessMode,
      contextMode,
      tailCharBudget: settings.tailCharBudget,
      ancestorCount: lineage.ancestors.length,
    });
    lineage.standbyContextPath = await saveStandbyContext(forkId, standbyContext);
  } else {
    initialPrompt = buildHandoffPrompt({
      snapshot,
      targetCwd,
      transcriptPath,
      indexPath,
      memoryAccessMode,
      contextMode,
      tailCharBudget: settings.tailCharBudget,
      intent,
      instruction: input.instruction,
      ancestorCount: lineage.ancestors.length,
    });
  }

  // 6. Create the independent forked agent first (no `parent` so it stays a peer tab),
  //    append the lineage card at the very top of its timeline, then optionally kick off turn #1.
  const agentConfig = {
    provider: targetProvider,
    ...(targetModeId ? { modeId: targetModeId } : {}),
    ...(targetThinkingOptionId ? { thinkingOptionId: targetThinkingOptionId } : {}),
    ...(targetOptions ? { options: targetOptions } : {}),
    ...(targetSystemPrompt ? { systemPrompt: targetSystemPrompt } : {}),
  };

  const agentMetadata: Record<string, JsonValue> = {
    [REF_FORK_METADATA_KEY]: lineage,
  };

  const createCommon = {
    config: agentConfig,
    title: forkTitle,
    labels: { [REF_FORK_LABEL_KEY]: "true" },
    metadata: agentMetadata,
  };

  const created = targetWorkspaceId
    ? await paseo.workspaces.ref(targetWorkspaceId).agents.create(createCommon)
    : await paseo.agents.create({ ...createCommon, cwd: targetCwd });

  // 7. Append the lineage card before any user message so it renders cleanly at the top.
  const cardData = lineageCardDataSchema.parse({
    forkId,
    sourceAgentId: sourceAgent.id,
    sourceWorkspaceId: sourceAgent.workspaceId ?? null,
    sourceTitle,
    sourceProvider: sourceProviderLabel,
    cutoffTurnIndex,
    totalSourceTurns: allTurns.length,
    transcriptPath,
    indexPath,
    memoryAccessMode,
    forkedAt,
    ancestorCount: lineage.ancestors.length,
    standby: isStandby,
  });

  try {
    await created.timeline.append({
      type: "plugin",
      id: `rfork-lineage-${forkId}`,
      kind: LINEAGE_CARD_KIND,
      version: LINEAGE_CARD_VERSION,
      data: cardData,
    });
  } catch (err) {
    console.error(
      "[paseo-ref-fork] failed to append lineage card:",
      err instanceof Error ? err.message : String(err),
    );
  }

  // 8. In "continue" mode, send the lightweight Reference Fork prompt immediately.
  //    In "standby" mode, leave the agent idle (zero initial tokens); context is injected via `agent.open.before`.
  if (initialPrompt) {
    await created.send(initialPrompt);
  }

  // 9. Persist UI selection for next time (conservative workspace memory: only remember same/worktree).
  if (input.rememberSelection) {
    const trimmedProviderInput = input.provider?.trim() || "";
    let savedTargetKind: LastForkSelection["targetKind"] = "same";
    let savedProfileId: string | null = null;
    let savedProvider: string | null = null;
    let savedModel: string | null = null;
    let savedModeId: string | null = null;
    const savedThinkingOptionId = input.thinkingOptionId?.trim() || null;

    if (requestedProfileId) {
      savedTargetKind = "profile";
      savedProfileId = requestedProfileId;
    } else if (trimmedProviderInput) {
      const [prov, ...modelRest] = trimmedProviderInput.split("/");
      if (prov) {
        savedTargetKind = "provider";
        savedProvider = prov;
        savedModel = modelRest.join("/") || null;
        savedModeId = input.modeId?.trim() || null;
      }
    }

    const selectionToSave: LastForkSelection = {
      version: 1,
      targetKind: savedTargetKind,
      profileId: savedProfileId,
      provider: savedProvider,
      model: savedModel,
      modeId: savedModeId,
      thinkingOptionId: savedThinkingOptionId,
      workspaceMode: workspaceMode === "worktree" ? "worktree" : "same",
      contextMode,
      memoryAccessMode,
      intent,
      updatedAt: new Date().toISOString(),
    };

    try {
      await saveLastSelection(selectionToSave);
    } catch (err) {
      console.error(
        "[paseo-ref-fork] failed to persist last selection:",
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  return {
    forkId,
    agentId: created.id,
    workspaceId: created.workspaceId ?? targetWorkspaceId,
    title: forkTitle,
    cutoffTurnIndex,
    totalSourceTurns: allTurns.length,
    transcriptPath,
    indexPath,
    memoryAccessMode,
    standby: isStandby,
  };
}

export async function handleReadSnapshotPreview(
  input: RpcInput<typeof readSnapshotPreviewRpc>,
): Promise<RpcOutput<typeof readSnapshotPreviewRpc>> {
  const snapshot = await loadSnapshotById(input.forkId);
  if (!snapshot) {
    throw new Error(`Snapshot not found for forkId: ${input.forkId}`);
  }
  const [transcriptPath, indexPath] = await Promise.all([
    resolveTranscriptPathIfExists(input.forkId),
    resolveIndexPathIfExists(input.forkId),
  ]);

  return {
    forkId: snapshot.forkId,
    sourceAgentId: snapshot.sourceAgentId,
    sourceTitle: snapshot.sourceTitle,
    sourceProvider: snapshot.sourceProvider,
    cutoffTurnIndex: snapshot.cutoffTurnIndex,
    totalSourceTurns: snapshot.totalSourceTurns,
    forkedAt: snapshot.forkedAt,
    transcriptPath,
    indexPath,
    turns: snapshot.turns.map(toTurnSummary),
  };
}

export async function handleCopyTurnRef(
  input: RpcInput<typeof copyTurnRefRpc>,
  context: PluginHandlerContext,
  settingsHandle: SettingsHandle,
): Promise<RpcOutput<typeof copyTurnRefRpc>> {
  const { paseo } = context;
  const settings = await readSettings(settingsHandle);

  const resolved = await resolveSourceSession(paseo, input.agentId);
  if (!resolved) {
    throw new Error(`Agent not found: ${input.agentId}`);
  }
  const sourceAgent = resolved.agent;
  const sourceTitle = sourceAgent.title?.trim() || `${sourceAgent.provider} session`;
  const sourceProviderLabel = sourceAgent.model
    ? `${sourceAgent.provider}/${sourceAgent.model}`
    : sourceAgent.provider;

  const entries = await sourceEntries(paseo, input.agentId, resolved);
  const allTurns = groupEntriesIntoTurns(entries);
  const { selectedTurns, cutoffTurnIndex, cutoffSeq } = sliceTurnsByCutoff(allTurns, {
    cutoffTurnIndex: input.cutoffTurnIndex,
    cutoffSeq: input.cutoffSeq,
  });

  const refId = makeCopyRefId(sourceAgent.id, cutoffTurnIndex, cutoffSeq);
  const snapshot: StoredSnapshot = {
    version: 1,
    forkId: refId,
    sourceAgentId: sourceAgent.id,
    sourceWorkspaceId: sourceAgent.workspaceId ?? null,
    sourceTitle,
    sourceProvider: sourceProviderLabel,
    sourceCwd: sourceAgent.cwd,
    cutoffSeq,
    cutoffTurnIndex,
    totalSourceTurns: allTurns.length,
    forkedAt: new Date().toISOString(),
    turns: selectedTurns,
  };

  // Always export the cleaned Markdown transcript + index for Copy Ref so any target agent can read it directly.
  const { snapshotPath, transcriptPath, indexPath } = await saveSnapshot(snapshot, true);

  const text = buildCopyTurnRefText({
    snapshot,
    snapshotPath,
    transcriptPath,
    indexPath,
    mode: settings.copyRefMode,
    charBudget: settings.tailCharBudget,
    locale: input.locale ?? "en",
  });

  return {
    refId,
    agentId: sourceAgent.id,
    turnIndex: cutoffTurnIndex,
    totalTurns: allTurns.length,
    snapshotPath,
    transcriptPath,
    text,
  };
}

export async function handleClearLastSelection(
  _input: RpcInput<typeof clearLastSelectionRpc>,
): Promise<RpcOutput<typeof clearLastSelectionRpc>> {
  const cleared = await clearLastSelection();
  return { cleared };
}
