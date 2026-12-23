"use client";

import { useEffect, useState } from "react";
import { FaInbox } from "react-icons/fa";
import styles from "./inbox-notice-banner.module.css";

type Props = {
  employeeId: string;
  onNavigate: (path: string) => void;
};

type InboxMessage = {
  title?: string;
  body?: string;
  readAt?: string | null;
};

export function InboxNoticeBanner({ employeeId, onNavigate }: Props) {
  const [unreadCount, setUnreadCount] = useState(0);
  const [preview, setPreview] = useState("");

  useEffect(() => {
    if (!employeeId || !/^\d+$/.test(employeeId)) {
      setUnreadCount(0);
      setPreview("");
      return;
    }
    let cancelled = false;
    fetch("/api/employee-inbox", {
      cache: "no-store",
      headers: {
        "x-employee-id": employeeId,
        "x-hrm-employee-id": employeeId,
      },
    })
      .then((res) => res.json())
      .then((data) => {
        if (cancelled || !data?.success) return;
        const messages = Array.isArray(data.messages) ? (data.messages as InboxMessage[]) : [];
        const unread = messages.filter((message) => !message.readAt);
        setUnreadCount(unread.length || Number(data.unreadCount) || 0);
        setPreview(String(unread[0]?.title || ""));
      })
      .catch(() => {
        if (!cancelled) {
          setUnreadCount(0);
          setPreview("");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [employeeId]);

  if (!unreadCount) return null;

  const heading =
    unreadCount === 1 ? "1 new message" : `${unreadCount} new messages`;

  return (
    <button
      type="button"
      className={styles.notice}
      onClick={() => onNavigate("/employee-dashboard/inbox")}
    >
      <span className={styles.icon} aria-hidden>
        <FaInbox />
        <span className={styles.dot}>{unreadCount > 9 ? "9+" : unreadCount}</span>
      </span>
      <span className={styles.copy}>
        <span className={styles.kicker}>Inbox</span>
        <span className={styles.title}>{heading}</span>
        {preview ? <span className={styles.preview}>{preview}</span> : null}
      </span>
      <span className={styles.action}>View inbox</span>
    </button>
  );
}
