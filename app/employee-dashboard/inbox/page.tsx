"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { FaBell } from "react-icons/fa";
import { parseTicketInstant } from "@/lib/ticket-time";
import { SERVER_TIMEZONE } from "@/lib/timezone";
import {
  clearInboxToasts,
  markAllInboxRead,
  markInboxMessageRead,
  useInbox,
  type InboxMessage,
} from "@/lib/inbox-store";
import { BackToDashboard } from "../components/BackToDashboard";
import { useEmployeeSession } from "../employee-session-context";
import { TungstenAlertCard } from "./TungstenAlertCard";
import styles from "./inbox.module.css";

type Filter = "all" | "alerts" | "other";

function storedEmployeeId() {
  if (typeof window === "undefined") return "";
  return localStorage.getItem("employeeId") || sessionStorage.getItem("employeeId") || "";
}

function formatWhen(value: string | null) {
  if (!value) return "";
  // Mongo/sqlNow stores naive UTC wall clock, e.g. "2026-12-23 15:25:52".
  const date = parseTicketInstant(value);
  if (!date) return value;
  return date.toLocaleString("en-US", {
    timeZone: SERVER_TIMEZONE,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export default function EmployeeInboxPage() {
  return (
    <Suspense fallback={null}>
      <EmployeeInbox />
    </Suspense>
  );
}

function EmployeeInbox() {
  const router = useRouter();
  const focusedAlert = Number(useSearchParams()?.get("alert")) || 0;
  const session = useEmployeeSession();
  const [employeeId, setEmployeeId] = useState("");
  const [checked, setChecked] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const inbox = useInbox(employeeId);
  const { messages, refresh } = inbox;
  const missingLogin = checked && !/^\d+$/.test(employeeId);
  const error = missingLogin
    ? "Please log in again to view your inbox."
    : inbox.loaded
      ? ""
      : inbox.error;
  const loading = !inbox.loaded && !error;
  const focusFound = messages.some((m) => m.alert?.id === focusedAlert);

  useEffect(() => {
    setEmployeeId(String(session.employeeId || storedEmployeeId()));
    setChecked(true);
  }, [session.employeeId]);

  useEffect(() => {
    clearInboxToasts();
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!focusedAlert || !focusFound) return;
    setFilter("all");
    const timer = window.setTimeout(() => {
      document.getElementById(`alert-${focusedAlert}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 50);
    return () => window.clearTimeout(timer);
  }, [focusedAlert, focusFound]);

  function markAllRead() {
    void markAllInboxRead();
  }

  function openMessage(message: InboxMessage) {
    const link = message.alert ? null : message.linkPath;
    if (!message.readAt) void markInboxMessageRead(message.id);
    if (link) router.push(link);
  }

  const alertCount = messages.filter((m) => m.alert).length;
  const otherCount = messages.length - alertCount;
  const hasUnread = messages.some((m) => !m.readAt);
  const shown = messages.filter((m) =>
    !alertCount || filter === "all" ? true : filter === "alerts" ? Boolean(m.alert) : !m.alert,
  );
  const filters: [Filter, string][] = [
    ["all", `All (${messages.length})`],
    ["alerts", `Attendance alerts (${alertCount})`],
    ["other", `Other (${otherCount})`],
  ];

  return (
    <div className={styles.page}>
      <BackToDashboard />
      <h1 className={styles.title}>Inbox</h1>
      <p className={styles.sub}>
        {alertCount
          ? "Attendance alerts and other messages."
          : "Reminders and messages from Human Resources."}
      </p>
      {alertCount ? (
        <div className={styles.toolbar}>
          {filters.map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={filter === key}
              className={`${styles.filterBtn} ${filter === key ? styles.filterActive : ""}`}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
          {hasUnread ? (
            <button
              type="button"
              className={`${styles.filterBtn} ${styles.markAll}`}
              onClick={() => void markAllRead()}
            >
              Mark all read
            </button>
          ) : null}
        </div>
      ) : null}
      {error ? <p className={styles.error}>{error}</p> : null}
      {loading ? <p className={styles.empty}>Loading inbox…</p> : null}
      {!loading && !error && messages.length === 0 ? (
        <p className={styles.empty}>Your inbox is empty.</p>
      ) : null}
      {messages.length > 0 && shown.length === 0 ? (
        <p className={styles.empty}>No messages here.</p>
      ) : null}
      <div className={styles.list}>
        {shown.map((message) => message.alert ? (
          <TungstenAlertCard
            key={message.id}
            alert={message.alert}
            title={message.title}
            when={formatWhen(message.createdAt)}
            unread={!message.readAt}
            focused={message.alert.id === focusedAlert}
            onRead={() => void openMessage(message)}
          />
        ) : (
          <button
            key={message.id}
            type="button"
            className={`${styles.card} ${message.readAt ? "" : styles.cardUnread}`}
            onClick={() => void openMessage(message)}
          >
            <span className={styles.avatar} aria-hidden>
              <FaBell />
            </span>
            <span className={styles.content}>
              <span className={styles.cardTop}>
                <span>
                  <span className={styles.from}>Human Resources</span>
                  <span className={styles.cardTitle}>{message.title}</span>
                </span>
                <span className={styles.time}>{formatWhen(message.createdAt)}</span>
              </span>
              <span className={styles.body}>{message.body}</span>
              <span className={styles.meta}>
                {!message.readAt ? <span className={styles.badge}>New</span> : null}
                {message.linkPath ? (
                  <span className={styles.action}>Upload documents</span>
                ) : null}
              </span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
