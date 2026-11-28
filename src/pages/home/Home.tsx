import { Link } from "react-router-dom";
import { Bell, ClipboardList, FileText, MapPin, TriangleAlert, Vote } from "lucide-react";
import CampaignSelect from "../../components/CampaignSelect";
import NoticeBoard from "../../components/NoticeBoard";
import ProgressRing from "../../components/ProgressRing";
import { FeaturedTaskCard, TaskRow } from "../../components/TaskCard";
import { EmptyState, ErrorState, Skeleton } from "../../components/ui/States";
import { useAgent } from "../../context/auth";
import { ALL_CAMPAIGNS, useCampaignScope } from "../../hooks/useCampaignScope";
import { useNotices } from "../../hooks/useNotices";
import { useTasks } from "../../hooks/useTasks";
import { greeting } from "../../lib/format";
import { isActionable } from "../../lib/tasks";
import { errorMessage } from "../../services/instance";
import type { Task } from "../../lib/types";

export default function Home() {
  const agent = useAgent();
  const tasksQuery = useTasks();
  const scope = useCampaignScope(tasksQuery);
  const unreadMessages = useNotices().unread.length;

  // Cancelled work drops out of the quota entirely.
  const tasks = (tasksQuery.data ?? []).filter((t) => t.status !== "Cancelled");
  const open = tasks.filter((t) => isActionable(t.status));
  const completed = tasks.length - open.length;
  const quota = tasks.length ? Math.round((completed / tasks.length) * 100) : 0;

  const shown = open.filter(scope.inScope);
  const openIn = (campaignId: string) =>
    campaignId === ALL_CAMPAIGNS
      ? open.length
      : open.filter((t) => t.campaignId === campaignId).length;

  // The task to push: whatever is already underway, else the most urgent.
  const featured: Task | undefined =
    shown.find((t) => t.status === "In Progress") ?? shown[0];
  const rest = shown.filter((t) => t.id !== featured?.id);

  return (
    <>
      <header className="safe-top border-b border-border bg-surface px-5 pb-5">
        <div className="mb-5 flex items-start justify-between gap-3">
          <div>
            <p className="mb-1 font-mono text-[10px] uppercase tracking-[0.28em] text-muted-foreground">
              SMHP Sentinel · Connect
            </p>
            <h1 className="font-display text-xl font-bold uppercase leading-none tracking-tight">
              HOME
            </h1>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span className="rounded-sm border border-primary/25 bg-primary/10 px-2 py-1 font-mono text-[10px] font-bold uppercase tracking-widest text-primary">
              {agent.role}
            </span>
            <Link
              to="/messages"
              aria-label={
                unreadMessages ? `Messages, ${unreadMessages} unread` : "Messages"
              }
              className="relative flex size-8 items-center justify-center rounded-sm border border-border text-muted-foreground hover:text-foreground"
            >
              <Bell className="size-4" aria-hidden />
              {unreadMessages > 0 && (
                <span className="absolute -right-1.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 font-mono text-[9px] font-bold text-destructive-foreground">
                  {unreadMessages > 9 ? "9+" : unreadMessages}
                </span>
              )}
            </Link>
          </div>
        </div>

        <div className="flex items-center gap-5">
          <ProgressRing value={quota} label="" />

          <div className="min-w-0 flex-1">
            <p className="text-xs leading-relaxed text-muted-foreground">
              {greeting()},
              <br />
              <span className="text-sm font-bold text-foreground">{agent.name}</span>
            </p>

            <div className="mt-2 h-1 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full bg-primary transition-[width] duration-700"
                style={{ width: `${quota}%` }}
              />
            </div>

            <p className="mt-2 font-mono text-[9px] font-bold uppercase tracking-widest text-muted-foreground">
              {completed}/{tasks.length} tasks complete
            </p>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-3 gap-2 font-mono">
          <Tile icon={<MapPin className="size-2.5" />} label="Location" value={agent.sector} />
          <Tile
            icon={<ClipboardList className="size-2.5" />}
            label="Open"
            value={`${open.length} task${open.length === 1 ? "" : "s"}`}
          />
          <Tile
            icon={<FileText className="size-2.5" />}
            label="Filed"
            value={String(agent.stats.reports)}
          />
        </div>
      </header>

      <div className="grid grid-cols-2 gap-2.5 px-4 pt-5">
        <Link
          to="/elections/new"
          className="flex flex-col items-center justify-center gap-2 rounded-sm border border-primary/30 bg-primary/10 py-3.5 font-mono text-[10px] font-bold uppercase tracking-widest text-primary transition-colors hover:bg-primary hover:text-primary-foreground"
        >
          <Vote className="size-4" aria-hidden />
          Election Report
        </Link>

        <Link
          to="/incidents/new"
          className="relative flex flex-col items-center justify-center gap-2 rounded-sm border border-destructive/30 bg-destructive/10 py-3.5 font-mono text-[10px] font-bold uppercase tracking-widest text-destructive transition-colors hover:bg-destructive hover:text-destructive-foreground"
        >
          <span
            className="absolute right-2 top-2 size-2 animate-pulse rounded-full bg-destructive"
            aria-hidden
          />
          <TriangleAlert className="size-4" aria-hidden />
          Report Incident
        </Link>
      </div>

      <NoticeBoard />

      <div className="space-y-3 px-4 pb-5 pt-4">
        <div className="flex items-center justify-between px-1">
          <p className="font-mono text-[10px] font-bold uppercase tracking-[0.24em] text-muted-foreground">
            Active Operations
          </p>
          <Link
            to="/tasks"
            className="font-mono text-[10px] font-bold uppercase tracking-widest text-primary"
          >
            All →
          </Link>
        </div>

        <CampaignSelect scope={scope} countFor={openIn} />

        {tasksQuery.failedCampaigns.length > 0 && (
          <p className="rounded-sm border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            Couldn't load tasks for {tasksQuery.failedCampaigns.map((c) => c.name).join(", ")}.{" "}
            <button
              type="button"
              onClick={() => void tasksQuery.refetch()}
              className="font-bold underline"
            >
              Retry
            </button>
          </p>
        )}

        {tasksQuery.isPending && (
          <div className="space-y-3">
            <Skeleton className="h-56 w-full" />
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        )}

        {tasksQuery.isError && (
          <ErrorState
            message={errorMessage(tasksQuery.error, "We couldn't load your tasks.")}
            onRetry={() => void tasksQuery.refetch()}
          />
        )}

        {tasksQuery.isSuccess && !featured && (
          <EmptyState
            icon={<ClipboardList className="size-7" />}
            title={scope.selectedCampaign ? `No open tasks in ${scope.selectedCampaign.name}` : "No open tasks"}
            message={
              scope.selectedCampaign
                ? "Everything in this campaign is done. Switch campaigns to see your other tasks."
                : "Everything assigned to you is done. New tasks appear here as soon as your administrator assigns them."
            }
          />
        )}

        {featured && <FeaturedTaskCard task={featured} showCampaign={scope.showCampaign} />}
        {rest.map((task) => (
          <TaskRow key={task.id} task={task} showCampaign={scope.showCampaign} />
        ))}
      </div>

    </>
  );
}

function Tile({
  icon,
  label,
  value,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
}) {
  return (
    <div className="rounded-sm border border-border bg-muted/50 p-2">
      <div className="mb-1 flex items-center gap-1 text-[8px] uppercase tracking-widest text-muted-foreground">
        <span aria-hidden>{icon}</span>
        {label}
      </div>
      <p className="truncate text-[10px] font-bold">{value}</p>
    </div>
  );
}
