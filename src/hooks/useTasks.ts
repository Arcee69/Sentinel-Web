import { useQueries } from "@tanstack/react-query";
import { useWorkspace } from "../context/auth";
import * as service from "../services/agentService";
import type { Task, WorkspaceCampaign } from "../lib/types";

export interface TasksResult {
  /** Every campaign's tasks that loaded; undefined until the first lands. */
  data: Task[] | undefined;
  /** The campaigns the agent works, the working campaign first. */
  campaigns: WorkspaceCampaign[];
  /** Campaigns whose tasks couldn't be loaded while others did. */
  failedCampaigns: WorkspaceCampaign[];
  isPending: boolean;
  isSuccess: boolean;
  /** True only when no campaign's tasks loaded. */
  isError: boolean;
  error: Error | null;
  refetch: () => Promise<unknown>;
}

/**
 * The agent's assigned tasks across every campaign they hold an assignment
 * in. Each campaign is its own query (`["tasks", campaignId]`), so invalidating
 * `["tasks"]` refreshes them all.
 */
export function useTasks(): TasksResult {
  const workspace = useWorkspace();
  const campaigns = service.workspaceCampaigns(workspace);

  return useQueries({
    queries: campaigns.map((campaign) => ({
      queryKey: ["tasks", campaign.id],
      queryFn: () => service.fetchTasks(workspace, campaign.id),
    })),
    combine: (results) => {
      const loaded = results.filter((r) => r.data !== undefined);
      const errored = results.filter((r) => r.isError && r.data === undefined);
      // Show whatever has landed; only a total failure is an error.
      const stillLoading = results.some((r) => r.isPending && !r.isError);
      const isError = !stillLoading && loaded.length === 0 && errored.length > 0;

      return {
        data: loaded.length ? loaded.flatMap((r) => r.data ?? []) : undefined,
        campaigns,
        failedCampaigns: loaded.length
          ? campaigns.filter((_, index) => results[index].isError && !results[index].data)
          : [],
        isPending: loaded.length === 0 && !isError,
        isSuccess: loaded.length > 0,
        isError,
        error: errored[0]?.error ?? null,
        refetch: () => Promise.all(results.map((r) => r.refetch())),
      };
    },
  });
}
