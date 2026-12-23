"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { FaBell } from "react-icons/fa";
import { parseTicketInstant } from "@/lib/ticket-time";
import { SERVER_TIMEZONE } from "@/lib/timezone";
import { BackToDashboard } from "../components/BackToDashboard";
import { useEmployeeSession } from "../employee-session-context";
import styles from "./inbox.module.css";

type InboxMessage = {
  id: number;
  title: string;
  body: string;
  linkPath: string | null;
  readAt: string | null;
  createdAt: string | null;
};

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
  const router = useRouter();
  const session = useEmployeeSession();
  const [employeeId, setEmployeeId] = useState("");
  const [messages, setMessages] = useState<InboxMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async (id: string) => {
    if (!id) {
      setError("Please log in again to view your inbox.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/employee-inbox", {
        cache: "no-store",
        headers: {
          "x-employee-id": id,
          "x-hrm-employee-id": id,
        },
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || "Could not load inbox");
      }
      setMessages(Array.isArray(data.messages) ? data.messages : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load inbox");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const id = session.employeeId || storedEmployeeId();
    setEmployeeId(id);
    void load(id);
  }, [session.employeeId, load]);

  async function openMessage(message: InboxMessage) {
    if (!message.readAt && employeeId) {
      try {
        await fetch("/api/employee-inbox", {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            "x-employee-id": employeeId,
            "x-hrm-employee-id": employeeId,
          },
          body: JSON.stringify({ messageId: message.id }),
        });
        window.dispatchEvent(new Event("hrm-inbox-changed"));
      } catch {
        /* still open the linked page */
      }
    }
    if (message.linkPath) router.push(message.linkPath);
    else {
      setMessages((current) =>
        current.map((row) =>
          row.id === message.id
            ? { ...row, readAt: row.readAt || new Date().toISOString() }
            : row,
        ),
      );
    }
  }

  return (
    <div className={styles.page}>
      <BackToDashboard />
      <h1 className={styles.title}>Inbox</h1>
      <p className={styles.sub}>Reminders and messages from Human Resources.</p>
      {error ? <p className={styles.error}>{error}</p> : null}
      {loading ? <p className={styles.empty}>Loading inbox…</p> : null}
      {!loading && !error && messages.length === 0 ? (
        <p className={styles.empty}>Your inbox is empty.</p>
      ) : null}
      <div className={styles.list}>
        {messages.map((message) => (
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
