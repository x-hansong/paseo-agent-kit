import { Component, type ComponentType, type ReactNode, useSyncExternalStore } from "react";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { Platform, Text, View } from "react-native";
import {
  KIT_BUNDLE_VERSION,
  kitReportClientDiagRpc,
  kitStateSubscription,
} from "../../shared/host/contracts.ts";
import type { ClientCapability, KitStateSnapshot } from "../../shared/host/types.ts";
import { kitHostMessages } from "./i18n.ts";
import { KitOverviewSettingsScreen } from "./overview-settings.tsx";
import type { KitClientModule } from "./types.ts";

export interface ClientModuleDiag {
  readonly id: string;
  readonly status: "mounted" | "skipped" | "failed" | "unmounted";
  readonly error: string | null;
}

export interface ClientHostDiagSnapshot {
  readonly version: string;
  readonly platform: string;
  readonly capabilities: Readonly<Record<string, boolean>>;
  readonly modules: Readonly<Record<string, ClientModuleDiag>>;
}

let currentClientDiag: ClientHostDiagSnapshot = {
  version: KIT_BUNDLE_VERSION,
  platform: Platform.OS,
  capabilities: {},
  modules: {},
};
const diagListeners = new Set<() => void>();

function updateClientDiag(next: ClientHostDiagSnapshot): void {
  currentClientDiag = next;
  for (const listener of diagListeners) {
    listener();
  }
}

export function useClientHostDiag(): ClientHostDiagSnapshot {
  return useSyncExternalStore(
    (listener) => {
      diagListeners.add(listener);
      return () => {
        diagListeners.delete(listener);
      };
    },
    () => currentClientDiag,
    () => currentClientDiag,
  );
}

interface BoundaryProps {
  readonly moduleId: string;
  readonly children: ReactNode;
}

interface BoundaryState {
  readonly error: Error | null;
}

export class ModuleErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error };
  }

  componentDidCatch(error: Error): void {
    console.error(`[paseo-agent-kit][${this.props.moduleId}] client UI render error`, error);
  }

  render(): ReactNode {
    if (this.state.error) {
      return (
        <View style={{ padding: 12 }}>
          <Text style={{ color: "#e5484d", fontSize: 13 }}>
            Module {this.props.moduleId} failed: {this.state.error.message}
          </Text>
        </View>
      );
    }
    return this.props.children;
  }
}

export function wrapWithModuleBoundary<P extends object>(
  moduleId: string,
  Inner: ComponentType<P>,
): ComponentType<P> {
  function Guarded(props: P) {
    return (
      <ModuleErrorBoundary moduleId={moduleId}>
        <Inner {...props} />
      </ModuleErrorBoundary>
    );
  }
  Guarded.displayName = `KitBoundary(${moduleId})`;
  return Guarded;
}

function hasCapability(client: PluginClientContext, capability: ClientCapability): boolean {
  return typeof (client as unknown as Record<string, unknown>)[capability] === "function";
}

function meetsClientCapabilities(
  client: PluginClientContext,
  required?: readonly ClientCapability[],
): boolean {
  if (!required || required.length === 0) return true;
  return required.every((cap) => hasCapability(client, cap));
}

/**
 * Builds a module-scoped PluginClientContext:
 * - Wraps every contributed React component and popover Content in ModuleErrorBoundary.
 * - Tracks every returned remover so modules that drop removers (e.g. paseo-exporter) still unload cleanly.
 * - Preserves `undefined` for optional newer Paseo client methods so capability checks keep working on >=0.18.0.
 */
export function createScopedClientContext(
  root: PluginClientContext,
  moduleId: string,
  trackedCleanups: Set<() => void>,
): PluginClientContext {
  function track(remove: () => void): () => void {
    let active = true;
    const wrapped = () => {
      if (!active) return;
      active = false;
      trackedCleanups.delete(wrapped);
      try {
        remove();
      } catch (err) {
        console.error(`[paseo-agent-kit][${moduleId}] registration cleanup failed`, err);
      }
    };
    trackedCleanups.add(wrapped);
    return wrapped;
  }

  function wrapButtonRegistration(
    reg: ReturnType<PluginClientContext["addComposerPill"]>,
  ): ReturnType<PluginClientContext["addComposerPill"]> {
    const remove = track(() => reg.remove());
    return {
      update: reg.update,
      remove,
    };
  }

  function wrapPopoverBehavior<T extends { behavior: any }>(button: T): T {
    if (button.behavior?.kind === "popover" && typeof button.behavior.Content === "function") {
      return {
        ...button,
        behavior: {
          ...button.behavior,
          Content: wrapWithModuleBoundary(moduleId, button.behavior.Content),
        },
      };
    }
    return button;
  }

  const scoped: Record<string, unknown> = {
    ...root,
    addScreen: (c: Parameters<PluginClientContext["addScreen"]>[0]) =>
      track(root.addScreen({ ...c, Component: wrapWithModuleBoundary(moduleId, c.Component) })),
    addSettingsScreen: (c: Parameters<PluginClientContext["addSettingsScreen"]>[0]) =>
      track(
        root.addSettingsScreen({
          ...c,
          Component: wrapWithModuleBoundary(moduleId, c.Component),
        }),
      ),
    addWorkspacePanel: (c: any) =>
      track(
        root.addWorkspacePanel({
          ...c,
          Component: wrapWithModuleBoundary(moduleId, c.Component),
        }),
      ),
    addFilePanel: (c: Parameters<PluginClientContext["addFilePanel"]>[0]) =>
      track(
        root.addFilePanel({ ...c, Component: wrapWithModuleBoundary(moduleId, c.Component) }),
      ),
    addComposerItem: (c: Parameters<PluginClientContext["addComposerItem"]>[0]) =>
      track(
        root.addComposerItem({
          ...c,
          Component: wrapWithModuleBoundary(moduleId, c.Component),
        }),
      ),
    addNewWorkspaceItem: (c: Parameters<PluginClientContext["addNewWorkspaceItem"]>[0]) =>
      track(
        root.addNewWorkspaceItem({
          ...c,
          Component: wrapWithModuleBoundary(moduleId, c.Component),
        }),
      ),
    addTimelineRenderer: (c: Parameters<PluginClientContext["addTimelineRenderer"]>[0]) =>
      track(
        root.addTimelineRenderer({
          ...c,
          Component: wrapWithModuleBoundary(moduleId, c.Component),
        }),
      ),
    addCommandCenterItem: (c: Parameters<PluginClientContext["addCommandCenterItem"]>[0]) =>
      track(root.addCommandCenterItem(c)),
    addSlashCommand: (c: Parameters<PluginClientContext["addSlashCommand"]>[0]) =>
      track(root.addSlashCommand(c)),
    addAttachmentSource: (c: Parameters<PluginClientContext["addAttachmentSource"]>[0]) =>
      track(root.addAttachmentSource(c)),
    addTheme: (c: Parameters<PluginClientContext["addTheme"]>[0]) => track(root.addTheme(c)),
    onNotificationOpen: (h: Parameters<PluginClientContext["onNotificationOpen"]>[0]) =>
      track(root.onNotificationOpen(h)),
    addHeaderButton: (c: Parameters<PluginClientContext["addHeaderButton"]>[0]) =>
      wrapButtonRegistration(
        root.addHeaderButton({ ...c, button: wrapPopoverBehavior(c.button) }),
      ),
    addComposerPill: (c: Parameters<PluginClientContext["addComposerPill"]>[0]) =>
      wrapButtonRegistration(
        root.addComposerPill({ ...c, button: wrapPopoverBehavior(c.button) }),
      ),
    subscribe: (contract: any, input: any, onEvent: any, options: any) => {
      const handle = root.subscribe(contract, input, onEvent, options);
      track(() => {
        if (typeof handle === "function") handle();
      });
      return handle;
    },
  };

  // Preserve absence of optional newer APIs so module capability checks degrade cleanly on >=0.18.0.
  const optionalComponentMethods = [
    "addAgentPanel",
    "addComposerPillItem",
    "addChatFooterItem",
    "addSidebarView",
    "addSidebarHeaderItem",
    "addSidebarFooterItem",
    "addSidebarFooterIcon",
    "addWorkspaceRowBadgeItem",
  ] as const;

  optionalComponentMethods.forEach((method) => {
    const raw = (root as unknown as Record<string, unknown>)[method];
    if (typeof raw === "function") {
      scoped[method] = (c: any) =>
        track(
          (raw as (arg: any) => () => void).call(root, {
            ...c,
            Component: wrapWithModuleBoundary(moduleId, c.Component),
          }),
        );
    } else {
      delete scoped[method];
    }
  });

  const optionalPlainMethods = [
    "addAction",
    "addKeybinding",
    "addCodeBlockRenderer",
    "addMarkdownMatcher",
    "addTimelineTransformer",
  ] as const;

  optionalPlainMethods.forEach((method) => {
    const raw = (root as unknown as Record<string, unknown>)[method];
    if (typeof raw === "function") {
      scoped[method] = (c: any) => track((raw as (arg: any) => () => void).call(root, c));
    } else {
      delete scoped[method];
    }
  });

  return scoped as unknown as PluginClientContext;
}

interface MountedClientModule {
  readonly userCleanup?: () => void;
  readonly tracked: Set<() => void>;
}

export function runClientHost(
  root: PluginClientContext,
  modules: readonly KitClientModule[],
): () => void {
  const hostCleanups: Array<() => void> = [];
  const mounted = new Map<string, MountedClientModule>();
  const moduleById = new Map(modules.map((mod) => [mod.meta.id, mod]));
  let disposed = false;

  // Option 1A: Overview settings screen comes first; enabled modules register their own settings screens beside it.
  hostCleanups.push(
    root.addSettingsScreen({
      id: "kit-overview",
      title: kitHostMessages.message("overviewTabTitle"),
      icon: "Blocks",
      Component: KitOverviewSettingsScreen,
    }),
  );

  const capabilities: Record<string, boolean> = {
    addChatFooterItem: typeof (root as unknown as Record<string, unknown>).addChatFooterItem === "function",
    addComposerPillItem: typeof (root as unknown as Record<string, unknown>).addComposerPillItem === "function",
    addAction: typeof (root as unknown as Record<string, unknown>).addAction === "function",
    addSlashCommand: typeof root.addSlashCommand === "function",
    addCommandCenterItem: typeof root.addCommandCenterItem === "function",
    subscribe: typeof root.subscribe === "function",
  };
  const moduleDiagMap: Record<string, ClientModuleDiag> = {};
  const publishDiag = () => {
    updateClientDiag({
      version: KIT_BUNDLE_VERSION,
      platform: Platform.OS,
      capabilities,
      modules: { ...moduleDiagMap },
    });
  };

  function unmountModule(moduleId: string): void {
    const entry = mounted.get(moduleId);
    if (!entry) return;
    mounted.delete(moduleId);
    if (entry.userCleanup) {
      try {
        entry.userCleanup();
      } catch (err) {
        console.error(`[paseo-agent-kit][${moduleId}] client cleanup failed`, err);
      }
    }
    for (const remove of [...entry.tracked]) {
      remove();
    }
    entry.tracked.clear();
    moduleDiagMap[moduleId] = { id: moduleId, status: "unmounted", error: null };
    publishDiag();
  }

  function mountModule(mod: KitClientModule): void {
    const moduleId = mod.meta.id;
    if (disposed || mounted.has(moduleId)) return;
    if (!meetsClientCapabilities(root, mod.meta.requiredClientCapabilities)) {
      console.warn(
        `[paseo-agent-kit][${moduleId}] skipped on this client: missing required capabilities`,
      );
      moduleDiagMap[moduleId] = {
        id: moduleId,
        status: "skipped",
        error: "missing required capabilities",
      };
      publishDiag();
      return;
    }

    const tracked = new Set<() => void>();
    const scoped = createScopedClientContext(root, moduleId, tracked);
    try {
      const userCleanup = mod.contributeClient(scoped);
      mounted.set(moduleId, {
        userCleanup: typeof userCleanup === "function" ? userCleanup : undefined,
        tracked,
      });
      moduleDiagMap[moduleId] = { id: moduleId, status: "mounted", error: null };
      publishDiag();
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      console.error(`[paseo-agent-kit][${moduleId}] client contribute failed`, err);
      for (const remove of [...tracked]) {
        remove();
      }
      tracked.clear();
      moduleDiagMap[moduleId] = { id: moduleId, status: "failed", error: errorMsg };
      publishDiag();
    }
  }

  function reconcile(state: KitStateSnapshot): void {
    if (disposed) return;
    const enabledSet = new Set(
      state.modules.filter((m) => m.enabled && m.status !== "disabled").map((m) => m.id),
    );
    for (const mod of modules) {
      const shouldMount = enabledSet.has(mod.meta.id);
      if (shouldMount && !mounted.has(mod.meta.id)) {
        mountModule(mod);
      } else if (!shouldMount && mounted.has(mod.meta.id)) {
        unmountModule(mod.meta.id);
      }
    }
  }

  // Mount modules enabled by default immediately so initial render has zero flicker;
  // live state subscription reconciles overrides and hot toggles right after.
  for (const mod of modules) {
    if (mod.meta.defaultEnabled) {
      mountModule(mod);
    }
  }
  publishDiag();

  if (typeof root.rpc === "function") {
    void root
      .rpc(kitReportClientDiagRpc, {
        version: KIT_BUNDLE_VERSION,
        platform: Platform.OS,
        phase: "boot",
        capabilities,
        modules: Object.values(moduleDiagMap),
      })
      .catch(() => {});
  }

  if (typeof root.subscribe === "function") {
    const stopSub = root.subscribe(kitStateSubscription, {}, (event) => {
      if (event.type === "snapshot") {
        reconcile(event.state);
      }
    });
    hostCleanups.push(() => {
      if (typeof stopSub === "function") stopSub();
    });
  }

  return () => {
    disposed = true;
    for (const moduleId of [...mounted.keys()]) {
      unmountModule(moduleId);
    }
    for (const remove of hostCleanups) {
      try {
        remove();
      } catch (err) {
        console.error("[paseo-agent-kit] host client cleanup failed", err);
      }
    }
    hostCleanups.length = 0;
    moduleById.clear();
  };
}
