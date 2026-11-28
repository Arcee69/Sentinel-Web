import { Link } from "react-router-dom";
import { Megaphone, X } from "lucide-react";
import { noticeKindLabel, useMarkNoticesRead, useNotices } from "../hooks/useNotices";
import { timeAgo } from "../lib/format";

/**
 * Unread messages from the command desk — broadcasts, assignment and incident
 * alerts — across every campaign the agent works. Renders nothing when there
 * is nothing new, so it never pushes the agent's tasks down for no reason.
 * Read ones stay in the inbox at /messages.
 */
export default function NoticeBoard() {
  const { unread } = useNotices();
  const markRead = useMarkNoticesRead();

  if (unread.length === 0) return null;

  return (
    <section className="space-y-2 px-4 pt-4" aria-label="Messages">
      <div className="flex items-center justify-between px-1">
        <p className="font-mono text-[10px] font-bold uppercase tracking-[0.24em] text-muted-foreground">
          Messages · {unread.length} unread
        </p>
        <Link
          to="/messages"
          className="font-mono text-[10px] font-bold uppercase tracking-widest text-primary"
        >
          Inbox →
        </Link>
      </div>

      {unread.slice(0, 3).map((notice) => (
        <article
          key={notice.id}
          className="flex items-start gap-3 rounded-sm border border-primary/25 bg-primary/8 px-3 py-2.5"
        >
          <Megaphone className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
          <Link to="/messages" className="min-w-0 flex-1">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="truncate text-xs font-bold">{notice.title}</h3>
              <span className="shrink-0 font-mono text-[9px] text-muted-foreground">
                {timeAgo(notice.createdAt)}
              </span>
            </div>
            <p className="mt-0.5 line-clamp-3 text-[11px] leading-relaxed text-muted-foreground">
              {notice.body}
            </p>
            <p className="mt-1 font-mono text-[9px] font-bold uppercase tracking-widest text-primary/80">
              {noticeKindLabel(notice.kind)}
            </p>
          </Link>
          <button
            type="button"
            onClick={() => markRead.mutate([notice.id])}
            className="-mr-1 shrink-0 rounded-sm p-1 text-muted-foreground hover:text-foreground"
            aria-label={`Mark "${notice.title}" as read`}
          >
            <X className="size-3.5" />
          </button>
        </article>
      ))}
    </section>
  );
}
