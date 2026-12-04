import { createFileRoute } from "@tanstack/react-router";
import { LunaDiscussionDraftPage } from "../lunacode/discussions/LunaDiscussionDraftPage";

export const Route = createFileRoute("/_chat/discussions/new")({
  component: LunaDiscussionDraftPage,
});
