"use client";

import { FaInbox } from "react-icons/fa";
import { useInbox } from "@/lib/inbox-store";
import styles from "./inbox-notice-banner.module.css";

type Props = {
  employeeId: string;
  onNavigate: (path: string) => void;
};

export function InboxNoticeBanner({ employeeId, onNavigate }: Props) {
  const { messages } = useInbox(String(employeeId || ""));
  const unread = messages.filter((message) => !message.readAt);
  const unreadCount = unread.length;
  const preview = String(unread[0]?.title || "");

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
