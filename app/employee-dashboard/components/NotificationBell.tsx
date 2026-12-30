"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FaBell } from "react-icons/fa";
import { parseTicketInstant } from "@/lib/ticket-time";
import { SERVER_TIMEZONE } from "@/lib/timezone";
import { TUNGSTEN_BREAK_ALERT_KIND } from "@/lib/tungsten-break-alert-shared";
import {
  announceAlertOpened,
  inboxPath,
  isInboxOwner,
  markAllInboxRead,
  markAllInboxUnread,
  markInboxMessageRead,
  setInboxBellOpen,
  useInbox,
  type InboxMessage,
} from "@/lib/inbox-store";
import styles from "./notification-bell.module.css";

const PANEL_LIMIT = 30;

function formatWhen(value: string | null) {
  if (!value) return "";
  const date = parseTicketInstant(value);
  if (!date) return value;
  return date.toLocaleString("en-US", {
    timeZone: SERVER_TIMEZONE,
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function NotificationBell({ employeeId }: { employeeId: string }) {
  const router = useRouter();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [ringing, setRinging] = useState(false);
  const { messages, busy, arrivals, refresh } = useInbox(employeeId);
  const lastArrivals = useRef(arrivals);

  const unreadCount = messages.filter((message) => !message.readAt).length;

  useEffect(() => {
    if (arrivals === lastArrivals.current) return;
    lastArrivals.current = arrivals;
    if (!arrivals) return;
    setRinging(true);
    const timer = window.setTimeout(() => setRinging(false), 1600);
    return () => window.clearTimeout(timer);
  }, [arrivals]);

  useEffect(() => {
    if (!open) return;
    setInboxBellOpen(true);
    const onPointer = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      setInboxBellOpen(false);
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  function openMessage(message: InboxMessage) {
    if (!message.readAt) void markInboxMessageRead(message.id);
    setOpen(false);
    if (message.alert) announceAlertOpened(message.alert.id);
    if (message.linkPath) router.push(message.linkPath);
  }

  if (!employeeId || !isInboxOwner(employeeId)) return null;

  return (
    <div className={styles.wrap} ref={rootRef}>
      <button
        type="button"
        className={`${styles.bellBtn} ${unreadCount ? styles.bellUnread : ""} ${ringing ? styles.bellRing : ""}`}
        aria-label={
          unreadCount
            ? `${unreadCount} unread notification${unreadCount === 1 ? "" : "s"}`
            : "Notifications"
        }
        aria-expanded={open}
        onClick={() => {
          setOpen((current) => !current);
          if (!open) void refresh();
        }}
      >
        <FaBell />
        {unreadCount ? (
          <span key={unreadCount} className={styles.badge}>
            {unreadCount > 9 ? "9+" : unreadCount}
          </span>
        ) : null}
      </button>

      {open ? (
        <div className={styles.panel} role="dialog" aria-label="Notifications">
          <div className={styles.panelHead}>
            <strong>Notifications{unreadCount ? ` (${unreadCount} new)` : ""}</strong>
            <div className={styles.actions}>
              <button
                type="button"
                disabled={busy || unreadCount === 0}
                onClick={() => void markAllInboxRead()}
              >
                Mark all read
              </button>
              <button
                type="button"
                disabled={busy || messages.length === 0 || unreadCount === messages.length}
                onClick={() => void markAllInboxUnread()}
              >
                Mark all unread
              </button>
            </div>
          </div>
          <div className={styles.list}>
            {messages.length === 0 ? (
              <p className={styles.empty}>No notifications yet.</p>
            ) : (
              messages.slice(0, PANEL_LIMIT).map((message) => (
                <button
                  key={message.id}
                  type="button"
                  className={`${styles.item} ${message.readAt ? "" : styles.itemUnread}`}
                  onClick={() => openMessage(message)}
                >
                  {message.readAt ? null : <span className={styles.unreadDot} aria-hidden />}
                  {message.kind === TUNGSTEN_BREAK_ALERT_KIND ? (
                    <span className={styles.alertTag}>Attendance Alert</span>
                  ) : null}
                  <span className={styles.itemTitle}>{message.title}</span>
                  <span className={styles.itemBody}>{message.body}</span>
                  <span className={styles.itemTime}>{formatWhen(message.createdAt)}</span>
                </button>
              ))
            )}
          </div>
          <button
            type="button"
            className={styles.seeAll}
            onClick={() => {
              setOpen(false);
              router.push(inboxPath(employeeId));
            }}
          >
            See all in Inbox
          </button>
        </div>
      ) : null}
    </div>
  );
}
