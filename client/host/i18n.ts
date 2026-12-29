import { defineTranslations, useTranslation } from "@getpaseo/plugin/client";

export const kitHostMessages = defineTranslations({
  resources: {
    en: {
      overviewTabTitle: "Overview",
      sectionModules: "Modules",
      sectionOpenHook: "Session open behavior",
      policiesErrorPolicyLabel: "Agent Policies failure mode",
      policiesErrorPolicyHint:
        "Controls whether an error in Agent Policies during agent.open.before still opens the session (fail-open) or aborts opening (fail-closed).",
      policyFailOpen: "Fail-open (default)",
      policyFailClosed: "Fail-closed (strict)",
      originFirstParty: "Built-in",
      originThirdParty: "Vendored",
      statusRunning: "Running",
      statusDisabled: "Disabled",
      statusFailed: "Failed",
      loading: "Loading Agent Kit status...",
      loadError: "Failed to load Agent Kit status: {{error}}",
      toggleFailed: "Could not update module state: {{error}}",
      saveFailed: "Could not save Agent Kit settings.",
      openBeforeErrorPrefix: "Last open hook error: {{error}}",
      bootErrorPrefix: "Startup error: {{error}}",
      clientErrorPrefix: "Client mount error: {{error}}",
      clientRuntimeBanner: "Client bundle v{{version}} ({{platform}})",
      moduleBoundaryError: "Module {{moduleId}} failed to render: {{error}}",
    },
    "zh-CN": {
      overviewTabTitle: "总览",
      sectionModules: "模块开关与状态",
      sectionOpenHook: "会话打开行为",
      policiesErrorPolicyLabel: "Agent 策略注入异常降级",
      policiesErrorPolicyHint:
        "控制 agent.open.before 阶段 Agent Policies 抛错时是继续打开会话（fail-open），还是中止打开（fail-closed）。",
      policyFailOpen: "Fail-open（默认放行）",
      policyFailClosed: "Fail-closed（严格拦截）",
      originFirstParty: "内置",
      originThirdParty: "第三方集成",
      statusRunning: "运行中",
      statusDisabled: "已停用",
      statusFailed: "异常",
      loading: "正在加载 Agent 工具箱状态...",
      loadError: "加载 Agent 工具箱状态失败：{{error}}",
      toggleFailed: "切换模块状态失败：{{error}}",
      saveFailed: "保存 Agent 工具箱设置失败。",
      openBeforeErrorPrefix: "最近一次打开会话异常：{{error}}",
      bootErrorPrefix: "启动异常：{{error}}",
      clientErrorPrefix: "客户端挂载异常：{{error}}",
      clientRuntimeBanner: "客户端版本 v{{version}}（{{platform}}）",
      moduleBoundaryError: "模块 {{moduleId}} 渲染失败：{{error}}",
    },
  },
});

export function useKitHostI18n() {
  return useTranslation(kitHostMessages);
}
