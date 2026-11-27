import { useSyncExternalStore } from "react";
import { STORAGE_KEYS } from "../lib/constants";
import type { Task, WorkspaceCampaign } from "../lib/types";
import type { TasksResult } from "./useTasks";

export const ALL_CAMPAIGNS = "all";

/*
 * The campaign picked in any campaign dropdown, shared by Home, Tasks and
 * Profile so switching on one screen carries to the others. Remembered on the
 * device; an ID that no longer matches the agent's campaigns reads as "all".
 */

function readStored(): string {
  try {
    return localStorage.getItem(STORAGE_KEYS.campaignFilter) ?? ALL_CAMPAIGNS;
  } catch {
    return ALL_CAMPAIGNS;
  }
}

let selection = readStored();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setSelection(campaignId: string) {
  selection = campaignId;
  try {
    localStorage.setItem(STORAGE_KEYS.campaignFilter, campaignId);
  } catch {
    /* storage blocked — the in-memory choice still applies this session */
  }
  listeners.forEach((listener) => listener());
}

export interface CampaignScope {
  /** Campaigns the agent has tasks in, the working campaign first. */
  campaigns: WorkspaceCampaign[];
  /** True when tasks span more than one campaign, so there's something to pick. */
  multi: boolean;
  /** A campaign ID, or `ALL_CAMPAIGNS`. */
  selected: string;
  /** The selected campaign, or null for all. */
  selectedCampaign: WorkspaceCampaign | null;
  select: (campaignId: string) => void;
  inScope: (task: Task) => boolean;
  /** Mixed lists should say which campaign each task is under. */
  showCampaign: boolean;
}

export function useCampaignScope(tasksQuery: TasksResult): CampaignScope {
  const stored = useSyncExternalStore(subscribe, () => selection);
  const tasks = tasksQuery.data ?? [];

  const campaigns = tasksQuery.campaigns.filter((campaign) =>
    tasks.some((task) => task.campaignId === campaign.id),
  );
  const multi = campaigns.length > 1;
  const selectedCampaign = (multi && campaigns.find((c) => c.id === stored)) || null;
  const selected = selectedCampaign?.id ?? ALL_CAMPAIGNS;

  return {
    campaigns,
    multi,
    selected,
    selectedCampaign,
    select: setSelection,
    inScope: (task) => selected === ALL_CAMPAIGNS || task.campaignId === selected,
    showCampaign: multi && selected === ALL_CAMPAIGNS,
  };
}
