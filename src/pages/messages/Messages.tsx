import { CheckCheck, Inbox, Megaphone, RefreshCw } from "lucide-react";
import PageHeader from "../../components/PageHeader";
import Badge from "../../components/ui/Badge";
import { EmptyState, ErrorState, Skeleton } from "../../components/ui/States";
import { noticeKindLabel, useMarkNoticesRead, useNotices } from "../../hooks/useNotices";
import { cn, timeAgo } from "../../lib/format";
import { errorMessage } from "../../services/instance";
import type { Notice } from "../../lib/types";

/** Every message from the command desk, read and unread, newest first. */
export default function Messages() {
  const notices = useNotices();
  const markRead = useMarkNoticesRead();
  const all = notices.data ?? [];
  const unreadIds = notices.unread.map((notice) => notice.id);

  return (
    <>
      <PageHeader
        eyebrow="From the command desk"
        title="Messages"
        back
        action={
          unreadIds.length > 0 ? (
            <button
              type="button"
              onClick={() => markRead.mutate(unreadIds)}
              disabled={markRead.isPending}
              className="flex items-center gap-1.5 rounded-sm border border-border px-3 py-2 font-mono text-[10px] font-bold uppercase tracking-widest text-muted-foreground hover:text-foreground disabled:opacity-50"
            >
              <CheckCheck className="size-3.5" aria-hidden />
              Mark all read
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void notices.refetch()}
              disabled={notices.isFetching}
              aria-label="Check for new messages"
              className="flex size-9 items-center justify-center rounded-sm border border-border text-muted-foreground hover:text-foreground disabled:opacity-50"
            >
              <RefreshCw className={cn("size-4", notices.isFetching && "animate-spin")} aria-hidden />
            </button>
          )
        }
      />

      <div className="space-y-2.5 px-4 py-5">
        {notices.isPending &&
          Array.from({ length: 3 }).map((_, index) => (
            <Skeleton key={index} className="h-20 w-full" />
          ))}

        {notices.isError && (
          <ErrorState
            message={errorMessage(notices.error, "We couldn't load your messages.")}
            onRetry={() => void notices.refetch()}
          />
        )}

        {notices.isSuccess && all.length === 0 && (
          <EmptyState
            icon={<Inbox className="size-7" />}
            title="No messages yet"
            message="Broadcasts and alerts from your campaign's command desk appear here."
          />
        )}

        {all.map((notice) => (
          <MessageCard
            key={notice.id}
            notice={notice}
            showCampaign={notices.multiCampaign}
            onRead={() => markRead.mutate([notice.id])}
          />
        ))}
      </div>
    </>
  );
}

function MessageCard({
  notice,
  showCampaign,
  onRead,
}: {
  notice: Notice;
  showCampaign: boolean;
  onRead: () => void;
}) {
  return (
    <article
      className={cn(
        "rounded-sm border px-3.5 py-3",
        notice.read ? "border-border bg-surface" : "border-primary/30 bg-primary/8",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {!notice.read && (
            <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-label="Unread" />
          )}
          <Badge tone={notice.read ? undefined : "border border-primary/25 bg-primary/10 text-primary"}>
            <Megaphone className="mr-1 size-2.5" aria-hidden />
            {noticeKindLabel(notice.kind)}
          </Badge>
          {showCampaign && (
            <span className="truncate font-mono text-[9px] uppercase tracking-widest text-muted-foreground">
              {notice.campaignName}
            </span>
          )}
        </div>
        <time
          dateTime={notice.createdAt}
          className="shrink-0 font-mono text-[9px] text-muted-foreground"
        >
          {timeAgo(notice.createdAt)}
        </time>
      </div>

      <h2 className={cn("mt-2 text-sm", notice.read ? "font-semibold" : "font-bold")}>
        {notice.title}
      </h2>
      <p className="mt-1 whitespace-pre-line text-xs leading-relaxed text-muted-foreground">
        {notice.body}
      </p>

      {!notice.read && (
        <button
          type="button"
          onClick={onRead}
          className="mt-2.5 font-mono text-[10px] font-bold uppercase tracking-widest text-primary"
        >
          Mark as read
        </button>
      )}
    </article>
  );
}
