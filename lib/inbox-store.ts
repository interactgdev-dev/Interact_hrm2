"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { parseTicketInstant } from "@/lib/ticket-time";
import { playTicketSound, warmTicketSound } from "@/lib/ticket-toast-sound";
import {
  TUNGSTEN_BREAK_ALERT_KIND,
  type TungstenBreakAlertDetails,
} from "@/lib/tungsten-break-alert-shared";

/**
 * Single client-side source of truth for the inbox. The bell, the bottom
 * notifications, the dashboard banner and the Inbox page all read from here.
 */

export type InboxMessage = {
  id: number;
  kind?: string;
  title: string;
  body: string;
  linkPath: string | null;
  readAt: string | null;
  createdAt: string | null;
  alert?: TungstenBreakAlertDetails;
};

export type InboxState = {
  employeeId: string;
  messages: InboxMessage[];
  loaded: boolean;
  error: string;
  busy: boolean;
  /** Alert ids currently shown as bottom notifications, newest first. */
  toasts: number[];
  /** Bumped each time new alerts arrive, to ring the bell. */
  arrivals: number;
};

const POLL_MS = 15000;
const MAX_TOASTS = 20;
/** On a browser that has never shown alerts, older ones stay in the bell only. */
const FIRST_RUN_WINDOW_MS = 2 * 60 * 60 * 1000;
const CHANNEL = "hrm-inbox-sync";

const EMPTY: InboxState = {
  employeeId: "",
  messages: [],
  loaded: false,
  error: "",
  busy: false,
  toasts: [],
  arrivals: 0,
};

let state: InboxState = EMPTY;
const listeners = new Set<() => void>();
let subscribers = 0;
let timer: number | null = null;
let stopTimer: number | null = null;
let channel: BroadcastChannel | null = null;
let inflight: Promise<void> | null = null;
let again = false;
let version = 0;
let pendingWrites = 0;
let bellOpen = false;
const announcedMemory = new Map<string, number>();

function set(patch: Partial<InboxState>) {
  const next = { ...state, ...patch };
  if (next.toasts.length) {
    const unread = new Set(
      next.messages.filter((m) => m.alert && !m.readAt).map((m) => m.alert!.id),
    );
    next.toasts = next.toasts.filter((id) => unread.has(id));
  }
  state = next;
  listeners.forEach((l) => l());
}

/** Pass to `useInbox` for the admin portal's company-wide inbox. */
export const ADMIN_INBOX_ID = "admin";

export const isInboxOwner = (id: string) => id === ADMIN_INBOX_ID || /^\d+$/.test(id);
const validId = isInboxOwner;
export const inboxPath = (id: string) =>
  id === ADMIN_INBOX_ID ? "/admin/inbox" : "/employee-dashboard/inbox";
const endpoint = (id: string) => (id === ADMIN_INBOX_ID ? "/api/admin/inbox" : "/api/employee-inbox");
const headers = (id: string): Record<string, string> =>
  id === ADMIN_INBOX_ID
    ? { "x-hrm-portal": "admin", "x-login-id": localStorage.getItem("loginId") || "" }
    : { "x-employee-id": id, "x-hrm-employee-id": id };

function readAnnounced(id: string): number | null {
  const key = `hrm-alert-seen:${id}`;
  let value = announcedMemory.get(key) ?? null;
  try {
    const raw = localStorage.getItem(key);
    if (raw != null && Number.isFinite(Number(raw))) value = Math.max(value ?? 0, Number(raw));
  } catch {
    /* storage unavailable */
  }
  return value;
}

function writeAnnounced(id: string, value: number) {
  const key = `hrm-alert-seen:${id}`;
  announcedMemory.set(key, value);
  try {
    localStorage.setItem(key, String(value));
  } catch {
    /* storage unavailable */
  }
}

function claimNewAlerts(id: string): number[] {
  if (state.employeeId !== id || document.visibilityState !== "visible") return [];
  const alerts = state.messages.filter((m) => m.kind === TUNGSTEN_BREAK_ALERT_KIND && m.alert);
  const seen = readAnnounced(id);
  const newest = alerts.reduce((max, m) => Math.max(max, m.alert!.id), seen ?? 0);
  if (seen != null && newest <= seen) return [];
  writeAnnounced(id, newest);
  return alerts
    .filter((m) => {
      if (m.readAt || m.alert!.id <= (seen ?? 0)) return false;
      if (seen != null) return true;
      const at = parseTicketInstant(m.createdAt)?.getTime() ?? 0;
      return Date.now() - at <= FIRST_RUN_WINDOW_MS;
    })
    .map((m) => m.alert!.id)
    .sort((a, b) => b - a);
}

/** Announce each new alert once, in one visible tab. Hidden tabs wait until shown. */
async function announce() {
  const id = state.employeeId;
  if (!id || !state.loaded || document.visibilityState !== "visible") return;
  let fresh: number[];
  try {
    fresh = navigator.locks
      ? await navigator.locks.request(`hrm-alert-seen:${id}`, () => claimNewAlerts(id))
      : claimNewAlerts(id);
  } catch {
    fresh = claimNewAlerts(id);
  }
  if (!fresh.length || state.employeeId !== id) return;
  const watching = bellOpen || window.location.pathname.startsWith(inboxPath(id));
  set({
    arrivals: state.arrivals + 1,
    toasts: watching ? state.toasts : [...fresh, ...state.toasts].slice(0, MAX_TOASTS),
  });
  void playTicketSound();
}

async function fetchOnce(id: string) {
  const startedAt = version;
  try {
    const res = await fetch(endpoint(id), { cache: "no-store", headers: headers(id) });
    const data = await res.json().catch(() => null);
    if (state.employeeId !== id) return;
    if (!res.ok || !data?.success) throw new Error(data?.error || "Could not load inbox");
    // A read/unread change happened meanwhile; this response may be stale.
    if (startedAt !== version || pendingWrites > 0) {
      if (pendingWrites === 0) again = true;
      return;
    }
    set({ messages: Array.isArray(data.messages) ? data.messages : [], loaded: true, error: "" });
    void announce();
  } catch (err) {
    if (state.employeeId !== id) return;
    set({ error: err instanceof Error ? err.message : "Could not load inbox" });
  }
}

export function refreshInbox(): Promise<void> {
  const id = state.employeeId;
  if (!validId(id)) return Promise.resolve();
  if (inflight) {
    again = true;
    return inflight;
  }
  inflight = (async () => {
    do {
      again = false;
      if (validId(state.employeeId)) await fetchOnce(state.employeeId);
    } while (again);
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

type InboxAction =
  | { messageId: number }
  | { action: "markAllRead" | "markAllUnread" };

function apply(messages: InboxMessage[], action: InboxAction): InboxMessage[] {
  const now = new Date().toISOString();
  return messages.map((m) => {
    if ("messageId" in action) {
      return m.id === action.messageId && !m.readAt ? { ...m, readAt: now } : m;
    }
    if (action.action === "markAllUnread") return { ...m, readAt: null };
    return m.readAt ? m : { ...m, readAt: now };
  });
}

async function write(action: InboxAction): Promise<boolean> {
  const id = state.employeeId;
  if (!validId(id)) return false;
  version++;
  pendingWrites++;
  set({ messages: apply(state.messages, action), busy: true });
  let ok = false;
  try {
    const res = await fetch(endpoint(id), {
      method: "PATCH",
      keepalive: true,
      headers: { "Content-Type": "application/json", ...headers(id) },
      body: JSON.stringify(action),
    });
    const data = await res.json().catch(() => null);
    ok = Boolean(res.ok && data?.success);
  } catch {
    /* the refresh below restores the server state */
  } finally {
    pendingWrites--;
    version++;
    if (pendingWrites === 0) {
      set({ busy: false });
      channel?.postMessage({ employeeId: id });
      void refreshInbox();
    }
  }
  return ok;
}

export const markInboxMessageRead = (messageId: number) => write({ messageId });
export const markAllInboxRead = () => write({ action: "markAllRead" });
export const markAllInboxUnread = () => write({ action: "markAllUnread" });

/** Hides the bottom notification; the alert stays unread in the bell. */
export function dismissInboxToast(alertId: number) {
  set({ toasts: state.toasts.filter((id) => id !== alertId) });
}

/** Lets an already-mounted Inbox card expand when its alert is opened again from the bell. */
export const OPEN_ALERT_EVENT = "hrm-inbox-open-alert";
export function announceAlertOpened(alertId: number) {
  window.dispatchEvent(new CustomEvent(OPEN_ALERT_EVENT, { detail: alertId }));
}

export function clearInboxToasts() {
  if (state.toasts.length) set({ toasts: [] });
}

export function setInboxBellOpen(open: boolean) {
  bellOpen = open;
  if (open) clearInboxToasts();
}

const onWake = () => {
  if (document.visibilityState === "visible") void refreshInbox();
};

function start() {
  if (timer != null) return;
  warmTicketSound();
  timer = window.setInterval(() => void refreshInbox(), POLL_MS);
  window.addEventListener("focus", onWake);
  window.addEventListener("online", onWake);
  window.addEventListener("hrm-inbox-changed", onWake);
  document.addEventListener("visibilitychange", onWake);
  if (typeof BroadcastChannel !== "undefined") {
    channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = (e) => {
      if (e.data?.employeeId === state.employeeId) void refreshInbox();
    };
  }
}

function stop() {
  if (timer != null) window.clearInterval(timer);
  timer = null;
  window.removeEventListener("focus", onWake);
  window.removeEventListener("online", onWake);
  window.removeEventListener("hrm-inbox-changed", onWake);
  document.removeEventListener("visibilitychange", onWake);
  channel?.close();
  channel = null;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useInbox(employeeId: string): InboxState & { refresh: () => Promise<void> } {
  const snapshot = useSyncExternalStore(subscribe, () => state, () => EMPTY);

  useEffect(() => {
    if (!validId(employeeId)) return;
    subscribers++;
    if (stopTimer != null) {
      window.clearTimeout(stopTimer);
      stopTimer = null;
    }
    const switched = state.employeeId !== employeeId;
    if (switched) {
      version++;
      state = { ...EMPTY, employeeId };
      listeners.forEach((l) => l());
    }
    const wasRunning = timer != null;
    start();
    if (switched || (!inflight && (!wasRunning || !state.loaded))) void refreshInbox();
    return () => {
      subscribers--;
      // Survive the remount that happens when moving between pages.
      if (subscribers === 0) {
        stopTimer = window.setTimeout(() => {
          stopTimer = null;
          if (subscribers === 0) stop();
        }, 1000);
      }
    };
  }, [employeeId]);

  const refresh = useCallback(() => refreshInbox(), []);
  const current = validId(employeeId) && snapshot.employeeId === employeeId ? snapshot : EMPTY;
  return { ...current, refresh };
}
