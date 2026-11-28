import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { useNotices } from "./useNotices";

/**
 * Keeps the inbox polling on every screen and raises a toast when a new
 * message lands while the app is open. Messages already there at sign-in or
 * app open aren't toasted — Home and the inbox show those.
 */
export function useNoticeAlerts() {
  const { data } = useNotices();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const seen = useRef<Set<string> | null>(null);

  useEffect(() => {
    if (!data) return;

    // First load: remember what's there without announcing it.
    if (seen.current === null) {
      seen.current = new Set(data.map((notice) => notice.id));
      return;
    }

    const known = seen.current;
    const fresh = data.filter((notice) => !known.has(notice.id));
    fresh.forEach((notice) => known.add(notice.id));

    // The inbox is already on screen; it updates in place.
    if (pathname === "/messages") return;

    const unread = fresh.filter((notice) => !notice.read);
    if (unread.length === 0) return;

    const [latest] = unread;
    toast(unread.length === 1 ? latest.title : `${unread.length} new messages`, {
      description: unread.length === 1 ? latest.body : latest.title,
      action: { label: "View", onClick: () => navigate("/messages") },
    });
  }, [data, navigate, pathname]);
}
