import { access, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { ProjectOption } from "../../../shared/modules/ref-fork/contracts";

export interface RawProjectDescriptor {
  projectId: string;
  projectDisplayName: string;
  projectCustomName?: string | null;
  projectRootPath: string;
  projectKind: "directory" | "git" | "non_git";
}

export interface RawWorkspaceProjectRef extends RawProjectDescriptor {
  id: string;
  workspaceDirectory?: string;
  workspaceKind?: "directory" | "local_checkout" | "checkout" | "worktree";
}

export type DirectoryCheckResult =
  | { status: "ok"; canonicalPath: string }
  | { status: "missing" }
  | { status: "error"; message: string };

export async function checkDirectoryState(dirPath: string): Promise<DirectoryCheckResult> {
  try {
    const info = await stat(dirPath);
    if (!info.isDirectory()) {
      return { status: "missing" };
    }
    const canonicalPath = await realpath(dirPath).catch(() => path.resolve(dirPath));
    return { status: "ok", canonicalPath };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { status: "missing" };
    }
    return {
      status: "error",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function isExistingDirectory(dirPath: string): Promise<boolean> {
  const res = await checkDirectoryState(dirPath);
  return res.status === "ok";
}

async function isValidDotGitAt(dirPath: string): Promise<boolean> {
  const dotGitPath = path.join(dirPath, ".git");
  try {
    const info = await stat(dotGitPath);
    if (info.isDirectory()) {
      await access(path.join(dotGitPath, "HEAD"));
      return true;
    }
    if (info.isFile()) {
      const raw = await readFile(dotGitPath, "utf8");
      const firstLine = raw.split(/\r?\n/, 1)[0]?.trim() ?? "";
      const match = /^gitdir:\s*(.+)$/i.exec(firstLine);
      if (!match?.[1]) return false;
      const targetGitDir = path.resolve(dirPath, match[1].trim());
      await access(path.join(targetGitDir, "HEAD"));
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function findGitRepoRoot(startPath: string): Promise<string | null> {
  let current = path.resolve(startPath);
  for (let depth = 0; depth < 25; depth += 1) {
    if (await isValidDotGitAt(current)) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

export function resolveProjectDisplayName(project: RawProjectDescriptor): string {
  return (
    project.projectCustomName?.trim() ||
    project.projectDisplayName?.trim() ||
    path.basename(project.projectRootPath) ||
    project.projectId
  );
}

/**
 * Resolves the worktree target `(cwd, projectId?)` for implicit `/rfork --go` execution
 * when no explicit `targetProjectId` was supplied by the UI.
 *
 * Always anchors to the actual Git repository containing `sourceAgentCwd` so nested Git
 * repositories inside a `non_git` or outer parent Project are never overwritten by
 * `sourceWorkspace.projectRootPath`. Attaches `sourceWorkspace.projectId` only when the
 * workspace itself points to the same Git checkout/repository.
 */
export async function resolveImplicitWorktreeTarget(input: {
  sourceAgentCwd: string;
  sourceWorkspace: {
    projectId: string;
    projectRootPath: string;
    workspaceDirectory?: string;
  } | null;
}): Promise<{ cwd: string; projectId?: string } | null> {
  const agentRepoRoot = await findGitRepoRoot(input.sourceAgentCwd);
  if (!agentRepoRoot) return null;

  const canonicalAgentRepo = await realpath(agentRepoRoot).catch(() => agentRepoRoot);
  const ws = input.sourceWorkspace;
  if (!ws?.projectId) {
    return { cwd: agentRepoRoot };
  }

  // Match either the project's main root repo or the workspace's own linked worktree checkout.
  const candidateWsDirs = [ws.workspaceDirectory, ws.projectRootPath].filter(
    (d): d is string => Boolean(d),
  );
  for (const wsDir of candidateWsDirs) {
    const wsRepoRoot = await findGitRepoRoot(wsDir);
    if (!wsRepoRoot) continue;
    const canonicalWsRepo = await realpath(wsRepoRoot).catch(() => wsRepoRoot);
    if (canonicalWsRepo === canonicalAgentRepo) {
      const projectMainRepo = ws.projectRootPath
        ? await findGitRepoRoot(ws.projectRootPath)
        : null;
      return {
        cwd: projectMainRepo ?? agentRepoRoot,
        projectId: ws.projectId,
      };
    }
  }

  return { cwd: agentRepoRoot };
}

export async function buildProjectOptions(input: {
  rawProjects: readonly RawProjectDescriptor[];
  rawWorkspaces: readonly RawWorkspaceProjectRef[];
  currentProjectId: string | null;
  agentCwd: string;
  gitRepoRoot: string | null;
}): Promise<ProjectOption[]> {
  const { rawProjects, rawWorkspaces, currentProjectId, agentCwd, gitRepoRoot } = input;

  // Preserve activity rank from active workspaces (already sorted by activity_at desc).
  const activityRank = new Map<string, number>();
  rawWorkspaces.forEach((ws, idx) => {
    if (ws.projectId && !activityRank.has(ws.projectId)) {
      activityRank.set(ws.projectId, idx);
    }
  });

  // Merge registered projects from `paseo.projects.list()` with any active workspace project fallback.
  const byId = new Map<string, RawProjectDescriptor>();
  for (const proj of rawProjects) {
    if (!proj.projectId || !proj.projectRootPath) continue;
    byId.set(proj.projectId, proj);
  }
  for (const ws of rawWorkspaces) {
    if (!ws.projectId || !ws.projectRootPath || byId.has(ws.projectId)) continue;
    byId.set(ws.projectId, {
      projectId: ws.projectId,
      projectDisplayName: ws.projectDisplayName,
      projectCustomName: ws.projectCustomName,
      projectRootPath: ws.projectRootPath,
      projectKind: ws.projectKind,
    });
  }

  const inspected = await Promise.all(
    Array.from(byId.values()).map(async (proj) => {
      const dirState = await checkDirectoryState(proj.projectRootPath);
      if (dirState.status === "missing") {
        return null;
      }
      if (dirState.status === "error") {
        console.warn(
          `[paseo-ref-fork] skipping unreadable project "${proj.projectId}" at "${proj.projectRootPath}": ${dirState.message}`,
        );
        return null;
      }
      const isGit = Boolean(await findGitRepoRoot(dirState.canonicalPath));
      return {
        id: proj.projectId,
        name: resolveProjectDisplayName(proj),
        directory: proj.projectRootPath,
        canonicalDir: dirState.canonicalPath,
        projectKind: proj.projectKind,
        isGit,
        rank: activityRank.get(proj.projectId) ?? Number.POSITIVE_INFINITY,
      };
    }),
  );

  // Deduplicate if multiple project records ever point to the same physical directory (including symlinks).
  const byDir = new Map<string, NonNullable<(typeof inspected)[number]>>();
  for (const item of inspected) {
    if (!item) continue;
    const prev = byDir.get(item.canonicalDir);
    if (!prev) {
      byDir.set(item.canonicalDir, item);
      continue;
    }
    const itemIsCurrent = currentProjectId !== null && item.id === currentProjectId;
    const prevIsCurrent = currentProjectId !== null && prev.id === currentProjectId;
    if (itemIsCurrent && !prevIsCurrent) {
      byDir.set(item.canonicalDir, item);
    } else if (itemIsCurrent === prevIsCurrent && item.rank < prev.rank) {
      byDir.set(item.canonicalDir, item);
    }
  }

  const candidates = Array.from(byDir.values());
  const canonicalAgentCwd = await realpath(agentCwd).catch(() => path.resolve(agentCwd));
  const canonicalGitRoot = gitRepoRoot
    ? await realpath(gitRepoRoot).catch(() => path.resolve(gitRepoRoot))
    : null;

  let matchedCurrentId: string | null = null;
  if (currentProjectId) {
    const direct = candidates.find((c) => c.id === currentProjectId);
    if (direct) {
      matchedCurrentId = direct.id;
    } else {
      // If currentProjectId was deduplicated into a symlink sibling record, match via its canonical path.
      const rawCurrent = byId.get(currentProjectId);
      if (rawCurrent) {
        const rawCanonical = await realpath(rawCurrent.projectRootPath).catch(() =>
          path.resolve(rawCurrent.projectRootPath),
        );
        const byCanonical = candidates.find((c) => c.canonicalDir === rawCanonical);
        if (byCanonical) {
          matchedCurrentId = byCanonical.id;
        }
      }
    }
  } else {
    const exactCwd = candidates.find((c) => c.canonicalDir === canonicalAgentCwd);
    if (exactCwd) {
      matchedCurrentId = exactCwd.id;
    } else if (canonicalGitRoot) {
      const exactGit = candidates.find((c) => c.canonicalDir === canonicalGitRoot);
      if (exactGit) {
        matchedCurrentId = exactGit.id;
      }
    }
  }

  return candidates
    .map((c) => ({
      id: c.id,
      name: c.name,
      directory: c.directory,
      projectKind: c.projectKind,
      isGit: c.isGit,
      isCurrent: matchedCurrentId !== null && c.id === matchedCurrentId,
      rank: c.rank,
    }))
    .sort((a, b) => {
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
      if (a.rank !== b.rank) return a.rank - b.rank;
      return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    })
    .map(({ rank: _rank, ...option }) => option);
}
