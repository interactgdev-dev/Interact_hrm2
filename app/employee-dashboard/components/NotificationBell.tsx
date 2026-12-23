"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FaBell } from "react-icons/fa";
import { parseTicketInstant } from "@/lib/ticket-time";
import { SERVER_TIMEZONE } from "@/lib/timezone";
import styles from "./notification-bell.module.css";

type InboxMessage = {
  id: number;
  title: string;
  body: string;
  linkPath: string | null;
  readAt: string | null;
  createdAt: string | null;
};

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

export function notifyInboxChanged() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event("hrm-inbox-changed"));
}

export function NotificationBell({ employeeId }: { employeeId: string }) {
  const router = useRouter();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<InboxMessage[]>([]);
  const [busy, setBusy] = useState(false);

  const unreadCount = messages.filter((message) => !message.readAt).length;

  const load = useCallback(async () => {
    if (!employeeId || !/^\d+$/.test(employeeId)) {
      setMessages([]);
      return;
    }
    try {
      const res = await fetch("/api/employee-inbox", {
        cache: "no-store",
        headers: {
          "x-employee-id": employeeId,
          "x-hrm-employee-id": employeeId,
        },
      });
      const data = await res.json();
      if (!res.ok || !data?.success) return;
      setMessages(Array.isArray(data.messages) ? data.messages : []);
    } catch {
      /* keep last known list */
    }
  }, [employeeId]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 20000);
    const onChange = () => void load();
    window.addEventListener("hrm-inbox-changed", onChange);
    window.addEventListener("focus", onChange);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("hrm-inbox-changed", onChange);
      window.removeEventListener("focus", onChange);
    };
  }, [load]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  async function patchInbox(body: Record<string, unknown>) {
    if (!employeeId) return;
    setBusy(true);
    try {
      const res = await fetch("/api/employee-inbox", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "x-employee-id": employeeId,
          "x-hrm-employee-id": employeeId,
        },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) return;
      await load();
      notifyInboxChanged();
    } finally {
      setBusy(false);
    }
  }

  async function openMessage(message: InboxMessage) {
    if (!message.readAt) {
      await patchInbox({ messageId: message.id });
    }
    setOpen(false);
    if (message.linkPath) router.push(message.linkPath);
  }

  if (!employeeId || !/^\d+$/.test(employeeId)) return null;

  return (
    <div className={styles.wrap} ref={rootRef}>
      <button
        type="button"
        className={`${styles.bellBtn} ${unreadCount ? styles.bellUnread : ""}`}
        aria-label={
          unreadCount
            ? `${unreadCount} unread notification${unreadCount === 1 ? "" : "s"}`
            : "Notifications"
        }
        aria-expanded={open}
        onClick={() => {
          setOpen((current) => !current);
          if (!open) void load();
        }}
      >
        <FaBell />
        {unreadCount ? (
          <span className={styles.badge}>{unreadCount > 9 ? "9+" : unreadCount}</span>
        ) : null}
      </button>

      {open ? (
        <div className={styles.panel} role="dialog" aria-label="Notifications">
          <div className={styles.panelHead}>
            <strong>Notifications</strong>
            <div className={styles.actions}>
              <button
                type="button"
                disabled={busy || unreadCount === 0}
                onClick={() => void patchInbox({ action: "markAllRead" })}
              >
                Mark all read
              </button>
              <button
                type="button"
                disabled={busy || messages.length === 0 || unreadCount === messages.length}
                onClick={() => void patchInbox({ action: "markAllUnread" })}
              >
                Mark all unread
              </button>
            </div>
          </div>
          <div className={styles.list}>
            {messages.length === 0 ? (
              <p className={styles.empty}>No notifications yet.</p>
            ) : (
              messages.map((message) => (
                <button
                  key={message.id}
                  type="button"
                  className={`${styles.item} ${message.readAt ? "" : styles.itemUnread}`}
                  onClick={() => void openMessage(message)}
                >
                  <span className={styles.itemTitle}>{message.title}</span>
                  <span className={styles.itemBody}>{message.body}</span>
                  <span className={styles.itemTime}>{formatWhen(message.createdAt)}</span>
                </button>
              ))
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
