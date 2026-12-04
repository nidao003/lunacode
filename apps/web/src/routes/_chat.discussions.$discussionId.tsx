import { createFileRoute } from "@tanstack/react-router";
import { LunaDiscussionViewPage } from "../lunacode/discussions/LunaDiscussionViewPage";

export const Route = createFileRoute("/_chat/discussions/$discussionId")({
  component: LunaDiscussionViewPage,
});
