import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { createOrchestrationEnvironmentAtoms } from "@t3tools/client-runtime/state/orchestration";
import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentShell } from "./shell";

export const orchestrationEnvironment = createOrchestrationEnvironmentAtoms(connectionAtomRuntime, {
  shellState: environmentShell.stateValueAtom,
});

export const threadTitlesRead = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:orchestration:thread-titles-read",
  tag: ORCHESTRATION_V2_WS_METHODS.getThreadTitles,
});

export const delegateTaskCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:orchestration:delegate-task",
  tag: ORCHESTRATION_V2_WS_METHODS.delegateTask,
});

export const launchThreadCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:orchestration:launch-thread",
  tag: ORCHESTRATION_V2_WS_METHODS.launchThread,
});
