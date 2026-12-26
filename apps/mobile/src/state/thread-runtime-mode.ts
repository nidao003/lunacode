import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { threadCanApplyRuntimeModeImmediately } from "@t3tools/client-runtime/state/thread-workflows";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-react-native";

import * as Dialog from "../components/ui/Dialog";
import { m } from "../i18n/messages";
import { scopedThreadKey } from "../lib/scopedEntities";
import { appAtomRegistry } from "./atom-registry";
import { readEnvironmentScope } from "./session";
import { environmentThreadShells, environmentThreads, threadEnvironment } from "./threads";
import {
  releaseComposerDraftRuntimeMode,
  updateComposerDraftSettings,
} from "./use-composer-drafts";

const latestRequestByThreadKey = new Map<string, number>();
let nextRequestId = 0;

/** Persists an existing thread's permission mode change immediately, or reverts and explains why it cannot change mid-turn. */
export function selectThreadRuntimeMode(
  ref: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
  },
  value: RuntimeMode,
): void {
  const threadKey = scopedThreadKey(ref.environmentId, ref.threadId);
  updateComposerDraftSettings(threadKey, { runtimeMode: value });
  if (!readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope)) {
    return;
  }
  const thread = appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref));
  const detailResult = appAtomRegistry.get(
    environmentThreads.stateAtom(ref.environmentId, ref.threadId),
  );
  const projection = AsyncResult.isSuccess(detailResult)
    ? Option.getOrUndefined(detailResult.value.data)
    : undefined;
  if (!thread && !projection) {
    return;
  }
  if (
    !threadCanApplyRuntimeModeImmediately({
      threadStatus: thread?.source.status,
      projection,
    })
  ) {
    releaseComposerDraftRuntimeMode(threadKey, value);
    Dialog.alert(
      m(msg("Could not apply permission mode")),
      m(msg("Wait for the current turn to finish, or press Stop, then try again.")),
    );
    return;
  }
  const hadInFlight = latestRequestByThreadKey.has(threadKey);
  const currentRuntimeMode = thread?.runtimeMode ?? projection?.thread.runtimeMode;
  if (!hadInFlight && currentRuntimeMode === value) {
    releaseComposerDraftRuntimeMode(threadKey, value);
    return;
  }
  const requestId = ++nextRequestId;
  latestRequestByThreadKey.set(threadKey, requestId);
  void runAtomCommand(
    appAtomRegistry,
    threadEnvironment.setRuntimeMode,
    {
      environmentId: ref.environmentId,
      input: {
        threadId: ref.threadId,
        runtimeMode: value,
        createdAt: new Date().toISOString(),
      },
    },
    { label: "change permission mode", reportFailure: true, reportDefect: true },
  ).then((result) => {
    if (latestRequestByThreadKey.get(threadKey) !== requestId) {
      return;
    }
    latestRequestByThreadKey.delete(threadKey);
    if (result._tag === "Success") {
      releaseComposerDraftRuntimeMode(threadKey, value);
    } else if (!isAtomCommandInterrupted(result)) {
      releaseComposerDraftRuntimeMode(threadKey, value);
      const error = squashAtomCommandFailure(result);
      const detail = errorDisplayMessage(error, m) ?? m(msg("Try again."));
      Dialog.alert(
        m(msg("Could not apply permission mode")),
        m(msg`This permission mode was not saved. ${detail}`),
      );
    }
  });
}
