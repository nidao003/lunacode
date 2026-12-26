import { msg } from "gt-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { threadCanApplyRuntimeModeImmediately } from "@t3tools/client-runtime/state/thread-workflows";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { RegistryContext } from "@effect/atom-react";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useContext } from "react";
import { m } from "~/i18n/messages";

import { type ComposerThreadTarget, useComposerDraftStore } from "../../composerDraftStore";
import {
  environmentThreadShells,
  environmentThreadStateAtom,
  threadEnvironment,
} from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { stackedThreadToast, toastManager } from "../ui/toast";

const latestRequestByThreadKey = new Map<string, number>();
let nextRequestId = 0;

function allocateRuntimeModeRequestId(): number {
  nextRequestId += 1;
  return nextRequestId;
}

/** Persists a started thread's permission mode change immediately, or reverts and explains why it cannot change mid-turn. */
export function useApplyThreadRuntimeMode() {
  const registry = useContext(RegistryContext);
  const setRuntimeMode = useOrchestrationCommand(threadEnvironment.setRuntimeMode, {
    label: "change permission mode",
  });
  return async (target: ComposerThreadTarget, mode: RuntimeMode) => {
    if (typeof target === "string") return;
    const store = useComposerDraftStore.getState();
    const threadKey = scopedThreadKey(target);
    if (store.draftThreadsByThreadKey[threadKey]) return;
    const thread = registry.get(environmentThreadShells.threadShellAtom(target));
    const detailResult = registry.get(
      environmentThreadStateAtom(target.environmentId, target.threadId),
    );
    const projection = AsyncResult.isSuccess(detailResult)
      ? Option.getOrUndefined(detailResult.value.data)
      : undefined;
    if (!thread && !projection) return;
    if (
      !threadCanApplyRuntimeModeImmediately({
        threadStatus: thread?.source.status,
        projection,
      })
    ) {
      store.releaseRuntimeMode(target, mode);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg`Could not apply permission mode`),
          description: m(msg`Wait for the current turn to finish, or press Stop, then try again.`),
        }),
      );
      return;
    }
    const hadInFlight = latestRequestByThreadKey.has(threadKey);
    const currentRuntimeMode = thread?.runtimeMode ?? projection?.thread.runtimeMode;
    if (!hadInFlight && currentRuntimeMode === mode) {
      store.releaseRuntimeMode(target, mode);
      return;
    }
    const requestId = allocateRuntimeModeRequestId();
    latestRequestByThreadKey.set(threadKey, requestId);
    const result = await setRuntimeMode({
      environmentId: target.environmentId,
      input: {
        threadId: target.threadId,
        runtimeMode: mode,
        createdAt: new Date().toISOString(),
      },
    });
    if (latestRequestByThreadKey.get(threadKey) !== requestId) {
      return;
    }
    latestRequestByThreadKey.delete(threadKey);
    if (result._tag === "Success") {
      useComposerDraftStore.getState().releaseRuntimeMode(target, mode);
    } else if (!isAtomCommandInterrupted(result)) {
      useComposerDraftStore.getState().releaseRuntimeMode(target, mode);
      const error = squashAtomCommandFailure(result);
      const detail = thrownErrorMessage(error, m) ?? m(msg`Try again.`);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg`Could not apply permission mode`),
          description: m(msg`This permission mode was not saved. ${detail}`),
        }),
      );
    }
  };
}
