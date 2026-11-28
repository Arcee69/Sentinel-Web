import { useMutation, useQueries, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useWorkspace } from "../context/auth";
import { humanize } from "../lib/constants";
import * as service from "../services/agentService";
import { errorMessage } from "../services/instance";
import type { Notice } from "../lib/types";

/**
 * The notifications endpoint is an inbox, not a push channel, so the app has
 * to ask. Every screen shares these queries: they load when the app opens,
 * poll while it is in the foreground, and refresh when the agent comes back
 * to it or regains signal.
 */
const POLL_MS = 60_000;

export interface NoticesResult {
  /** Every campaign's messages, newest first; undefined until one loads. */
  data: Notice[] | undefined;
  unread: Notice[];
  /** True when the agent works in more than one campaign. */
  multiCampaign: boolean;
  isPending: boolean;
  isSuccess: boolean;
  /** True only when no campaign's inbox loaded. */
  isError: boolean;
  error: Error | null;
  isFetching: boolean;
  refetch: () => Promise<unknown>;
}

export function useNotices(): NoticesResult {
  const workspace = useWorkspace();
  const campaigns = service.workspaceCampaigns(workspace);

  return useQueries({
    queries: campaigns.map((campaign) => ({
      queryKey: ["notices", campaign.id],
      queryFn: () => service.fetchNotices(campaign),
      staleTime: 15_000,
      refetchInterval: POLL_MS,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
    })),
    combine: (results) => {
      const loaded = results.filter((r) => r.data !== undefined);
      const stillLoading = results.some((r) => r.isPending && !r.isError);
      const isError = !stillLoading && loaded.length === 0 && results.some((r) => r.isError);
      const data = loaded.length
        ? loaded
            .flatMap((r) => r.data ?? [])
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        : undefined;

      return {
        data,
        unread: (data ?? []).filter((notice) => !notice.read),
        multiCampaign: campaigns.length > 1,
        isPending: loaded.length === 0 && !isError,
        isSuccess: loaded.length > 0,
        isError,
        error: results.find((r) => r.isError)?.error ?? null,
        isFetching: results.some((r) => r.isFetching),
        refetch: () => Promise.all(results.map((r) => r.refetch())),
      };
    },
  });
}

/** Marks messages read, updating every inbox at once rather than after the round trip. */
export function useMarkNoticesRead() {
  const queryClient = useQueryClient();

  const setRead = (ids: string[]) =>
    queryClient.setQueriesData<Notice[]>({ queryKey: ["notices"] }, (notices) =>
      notices?.map((notice) => (ids.includes(notice.id) ? { ...notice, read: true } : notice)),
    );

  return useMutation({
    mutationFn: async (ids: string[]) => {
      // One request per message; the endpoint is safe to repeat.
      await Promise.all(ids.map((id) => service.markNoticeRead(id)));
    },
    onMutate: async (ids) => {
      await queryClient.cancelQueries({ queryKey: ["notices"] });
      setRead(ids);
    },
    onError: (error) => {
      toast.error(errorMessage(error, "Couldn't mark that as read. Try again."));
    },
    // Re-read either way so the inbox matches the server.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["notices"] }),
  });
}

const KIND_LABEL: Record<string, string> = {
  campaign_broadcast: "Broadcast",
  broadcast: "Broadcast",
  incident: "Incident",
  incident_alert: "Incident",
  assignment: "Assignment",
};

export function noticeKindLabel(kind: string): string {
  return KIND_LABEL[kind] ?? humanize(kind);
}
