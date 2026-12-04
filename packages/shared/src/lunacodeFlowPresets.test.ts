import { describe, expect, it } from "vite-plus/test";

import {
  createStarterFlowSpec,
  pickRecommendedCrossProviderPair,
  type FlowProviderOption,
} from "./lunacodeFlowPresets.ts";

function makeProviderOption(
  instanceId: string,
  driver: string,
  modelSlug: string,
  enabled = true,
): FlowProviderOption {
  return {
    instanceId,
    driver,
    enabled,
    models: [{ slug: modelSlug, isDefault: true }],
  };
}

describe("lunacodeFlowPresets cross-provider support", () => {
  it("picks recommended planner and executor pair across enabled providers", () => {
    expect(pickRecommendedCrossProviderPair([])).toEqual({ isCrossProvider: false });

    const single = pickRecommendedCrossProviderPair([
      makeProviderOption("claude-main", "claudeAgent", "claude-sonnet-4"),
      makeProviderOption("codex-off", "codex", "gpt-5.4", false),
    ]);
    expect(single).toEqual({
      plannerProviderInstanceId: "claude-main",
      plannerModel: "claude-sonnet-4",
      executorProviderInstanceId: "claude-main",
      executorModel: "claude-sonnet-4",
      isCrossProvider: false,
    });

    const multi = pickRecommendedCrossProviderPair([
      makeProviderOption("codex-main", "codex", "gpt-5.4"),
      makeProviderOption("claude-main", "claudeAgent", "claude-sonnet-4"),
    ]);
    expect(multi).toEqual({
      plannerProviderInstanceId: "claude-main",
      plannerModel: "claude-sonnet-4",
      executorProviderInstanceId: "codex-main",
      executorModel: "gpt-5.4",
      isCrossProvider: true,
    });

    const agPlusClaude = pickRecommendedCrossProviderPair([
      makeProviderOption("ag-main", "antigravity", "gemini-2.5-pro"),
      makeProviderOption("claude-main", "claudeAgent", "claude-sonnet-4"),
    ]);
    expect(agPlusClaude).toEqual({
      plannerProviderInstanceId: "claude-main",
      plannerModel: "claude-sonnet-4",
      executorProviderInstanceId: "ag-main",
      executorModel: "gemini-2.5-pro",
      isCrossProvider: true,
    });
  });

  it("keeps backward compatibility when only providerInstanceId and model are provided", () => {
    const spec = createStarterFlowSpec({
      name: "legacy-plan",
      template: "feature-plan-ship",
      providerInstanceId: "codex-main",
      model: "gpt-5.4",
    });

    expect(spec.bots.planner?.providerInstanceId).toBe("codex-main");
    expect(spec.bots.planner?.model).toBe("gpt-5.4");
    expect(spec.bots.executor?.providerInstanceId).toBe("codex-main");
    expect(spec.bots.executor?.model).toBe("gpt-5.4");
    expect(spec.bots.reviewer?.providerInstanceId).toBe("codex-main");
  });

  it("assigns distinct planner/reviewer vs executor/fixer models across templates", () => {
    const planShip = createStarterFlowSpec({
      name: "split-plan",
      template: "feature-plan-ship",
      plannerProviderInstanceId: "claude-main",
      plannerModel: "claude-sonnet-4",
      executorProviderInstanceId: "codex-main",
      executorModel: "gpt-5.4",
    });
    expect(planShip.bots.planner?.providerInstanceId).toBe("claude-main");
    expect(planShip.bots.reviewer?.providerInstanceId).toBe("claude-main");
    expect(planShip.bots.executor?.providerInstanceId).toBe("codex-main");
    expect(planShip.bots.executor?.model).toBe("gpt-5.4");

    const bugFix = createStarterFlowSpec({
      name: "split-bug",
      template: "bug-repro-fix",
      plannerProviderInstanceId: "claude-main",
      plannerModel: "claude-sonnet-4",
      executorProviderInstanceId: "codex-main",
      executorModel: "gpt-5.4",
    });
    expect(bugFix.bots.scout?.providerInstanceId).toBe("claude-main");
    expect(bugFix.bots.reviewer?.providerInstanceId).toBe("claude-main");
    expect(bugFix.bots.reproducer?.providerInstanceId).toBe("codex-main");
    expect(bugFix.bots.fixer?.providerInstanceId).toBe("codex-main");

    const ciDoctor = createStarterFlowSpec({
      name: "split-ci",
      template: "ci-doctor-autofix",
      plannerProviderInstanceId: "claude-main",
      plannerModel: "claude-sonnet-4",
      executorProviderInstanceId: "codex-main",
      executorModel: "gpt-5.4",
    });
    expect(ciDoctor.bots.ci_doctor?.providerInstanceId).toBe("claude-main");
    expect(ciDoctor.bots.reviewer?.providerInstanceId).toBe("claude-main");
    expect(ciDoctor.bots.ci_fixer?.providerInstanceId).toBe("codex-main");

    const docsSync = createStarterFlowSpec({
      name: "split-docs",
      template: "docs-drift-sync",
      plannerProviderInstanceId: "claude-main",
      plannerModel: "claude-sonnet-4",
      executorProviderInstanceId: "codex-main",
      executorModel: "gpt-5.4",
    });
    expect(docsSync.bots.docs_auditor?.providerInstanceId).toBe("claude-main");
    expect(docsSync.bots.docs_writer?.providerInstanceId).toBe("codex-main");

    const triage = createStarterFlowSpec({
      name: "split-triage",
      template: "issue-triage",
      plannerProviderInstanceId: "claude-main",
      plannerModel: "claude-sonnet-4",
      executorProviderInstanceId: "codex-main",
      executorModel: "gpt-5.4",
    });
    expect(triage.bots.triager?.providerInstanceId).toBe("claude-main");
    expect(triage.bots.fixer?.providerInstanceId).toBe("codex-main");

    const humanGate = createStarterFlowSpec({
      name: "split-gate",
      template: "human-gate",
      plannerProviderInstanceId: "claude-main",
      plannerModel: "claude-sonnet-4",
      executorProviderInstanceId: "codex-main",
      executorModel: "gpt-5.4",
    });
    expect(humanGate.bots.planner?.providerInstanceId).toBe("claude-main");
    expect(humanGate.bots.executor?.providerInstanceId).toBe("codex-main");
  });
});
