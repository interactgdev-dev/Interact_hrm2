"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import LayoutDashboard from "@/app/layout-dashboard";
import { BackToDashboard } from "@/app/employee-dashboard/components/BackToDashboard";
import { TungstenAlertCard } from "@/app/employee-dashboard/inbox/TungstenAlertCard";
import styles from "@/app/employee-dashboard/inbox/inbox.module.css";
import { isAdminBrowserSession } from "@/lib/access-control/employee-shell";
import { ADMIN_INBOX_ID, clearInboxToasts, markAllInboxRead, markInboxMessageRead, useInbox } from "@/lib/inbox-store";
import { parseTicketInstant } from "@/lib/ticket-time";
import { SERVER_TIMEZONE } from "@/lib/timezone";

function formatWhen(value: string | null) {
  if (!value) return "";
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

export default function AdminInboxPage() {
  return (
    <LayoutDashboard>
      <Suspense fallback={null}>
        <AdminInbox />
      </Suspense>
    </LayoutDashboard>
  );
}

function AdminInbox() {
  const focusedAlert = Number(useSearchParams()?.get("alert")) || 0;
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null);
  const [department, setDepartment] = useState("");
  const inbox = useInbox(isAdmin ? ADMIN_INBOX_ID : "");
  const { messages, refresh } = inbox;
  const error =
    isAdmin === false ? "Please log in as admin to view this inbox." : inbox.loaded ? "" : inbox.error;
  const loading = !inbox.loaded && !error;
  const focusFound = messages.some((m) => m.alert?.id === focusedAlert);

  useEffect(() => {
    setIsAdmin(isAdminBrowserSession());
  }, []);

  useEffect(() => {
    clearInboxToasts();
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!focusedAlert || !focusFound) return;
    setDepartment("");
    const timer = window.setTimeout(() => {
      document.getElementById(`alert-${focusedAlert}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 50);
    return () => window.clearTimeout(timer);
  }, [focusedAlert, focusFound]);

  const counts = new Map<string, number>();
  for (const m of messages) {
    const name = m.alert?.department || "";
    if (name) counts.set(name, (counts.get(name) || 0) + 1);
  }
  const departments = [...counts.keys()].sort((a, b) => a.localeCompare(b));
  const active = counts.has(department) ? department : "";
  const shown = active ? messages.filter((m) => m.alert?.department === active) : messages;
  const hasUnread = messages.some((m) => !m.readAt);

  return (
    <div className={styles.page} style={{ paddingTop: 24 }}>
      <BackToDashboard href="/dashboard" />
      <h1 className={styles.title}>Inbox</h1>
      <p className={styles.sub}>Attendance alerts from all departments.</p>
      {messages.length ? (
        <div className={styles.toolbar}>
          {["", ...departments].map((name) => (
            <button
              key={name || "all"}
              type="button"
              aria-pressed={active === name}
              className={`${styles.filterBtn} ${active === name ? styles.filterActive : ""}`}
              onClick={() => setDepartment(name)}
            >
              {name ? `${name} (${counts.get(name)})` : `All (${messages.length})`}
            </button>
          ))}
          {hasUnread ? (
            <button
              type="button"
              className={`${styles.filterBtn} ${styles.markAll}`}
              onClick={() => void markAllInboxRead()}
            >
              Mark all read
            </button>
          ) : null}
        </div>
      ) : null}
      {error ? <p className={styles.error}>{error}</p> : null}
      {loading ? <p className={styles.empty}>Loading inbox…</p> : null}
      {!loading && !error && messages.length === 0 ? (
        <p className={styles.empty}>No attendance alerts yet.</p>
      ) : null}
      <div className={styles.list}>
        {shown.map((message) =>
          message.alert ? (
            <TungstenAlertCard
              key={message.id}
              alert={message.alert}
              title={message.title}
              when={formatWhen(message.createdAt)}
              unread={!message.readAt}
              focused={message.alert.id === focusedAlert}
              onRead={() => {
                if (!message.readAt) void markInboxMessageRead(message.id);
              }}
            />
          ) : null,
        )}
      </div>
    </div>
  );
}
