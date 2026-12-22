import { describe, expect, it } from "vite-plus/test";
import { parseOneStepPlanCommand } from "./planCommand.logic";

describe("parseOneStepPlanCommand", () => {
  it("extracts prompt body for /plan <prompt> with leading whitespace or newlines", () => {
    expect(parseOneStepPlanCommand("/plan 设计登录方案")).toBe("设计登录方案");
    expect(parseOneStepPlanCommand("  /PLAN\n重构侧边栏状态  ")).toBe("重构侧边栏状态");
  });

  it("ignores bare /plan, whitespace-only arguments, and similar prefixes", () => {
    expect(parseOneStepPlanCommand("/plan")).toBeNull();
    expect(parseOneStepPlanCommand("/plan   ")).toBeNull();
    expect(parseOneStepPlanCommand("/planning something")).toBeNull();
    expect(parseOneStepPlanCommand("hello /plan world")).toBeNull();
  });
});
