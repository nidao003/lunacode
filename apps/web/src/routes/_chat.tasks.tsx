import { createFileRoute } from "@tanstack/react-router";
import { LunaTasksPage, type TasksPageSearch } from "../lunacode/tasks/LunaTasksPage";

export const Route = createFileRoute("/_chat/tasks")({
  validateSearch: (raw: Record<string, unknown>): TasksPageSearch => ({
    ...(raw.new === "1" ? { new: "1" } : {}),
    ...(typeof raw.task === "string" && raw.task ? { task: raw.task.slice(0, 100) } : {}),
  }),
  component: LunaTasksPage,
});
