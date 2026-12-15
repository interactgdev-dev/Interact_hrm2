"use client";

import React from "react";
import { GuardIdleFaceVerifyModal } from "@/app/components/GuardIdleFaceVerifyModal";
import {
  areFaceModelsLoaded,
  ensureFaceModelsLoaded,
  prefetchFaceModelAssets,
  preloadFaceRuntime,
} from "@/lib/face-client-engine";

/**
 * Guard idle FaceVerify — same modal as Break.
 * Server passes URL params so the card paints on first frame (no white slab).
 * Models are prefetched immediately; agent can restart a check without reload
 * via window.__hrmStartFaceCheck (keeps TF models in memory).
 */

if (typeof window !== "undefined") {
  preloadFaceRuntime();
  prefetchFaceModelAssets();
  void ensureFaceModelsLoaded().catch(() => undefined);
}

type BridgeResult = {
  cameraOk: boolean;
  atSeat: boolean;
  code: string;
  error?: string | null;
  similarity?: number | null;
};

type StartPayload = {
  employeeId: string;
  employeeName?: string;
  checkId?: string | null;
};

type Props = {
  initialEmployeeId: string;
  initialEmployeeName: string;
  initialCheckId: string | null;
  initialEmbed: boolean;
  warmOnly: boolean;
};

function postUiReady() {
  try {
    const w = window as Window & {
      chrome?: { webview?: { postMessage: (msg: string) => void } };
    };
    w.chrome?.webview?.postMessage(JSON.stringify({ type: "ui-ready" }));
  } catch {
    /* not WebView2 */
  }
}

async function postToAgent(payload: BridgeResult, checkId: string | null) {
  if (checkId) {
    try {
      await fetch("/api/biometric/presence-session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ check_id: checkId, result: payload }),
      });
    } catch {
      /* ignore */
    }
  }

  try {
    const w = window as Window & {
      chrome?: { webview?: { postMessage: (msg: string) => void } };
    };
    w.chrome?.webview?.postMessage(JSON.stringify(payload));
  } catch {
    /* ignore */
  }

  (window as unknown as { __presenceResult?: BridgeResult }).__presenceResult = payload;
  document.title = `presence:${payload.atSeat ? "1" : "0"}:${payload.code}`;

  // Do NOT window.close() in WebView embed — agent hides the host and reuses models.
  const isWebView = Boolean(
    (window as Window & { chrome?: { webview?: unknown } }).chrome?.webview,
  );
  if (!isWebView) {
    window.setTimeout(() => {
      try {
        window.close();
      } catch {
        /* ignore */
      }
    }, 200);
  }
}

/** Skip FaceVerify Ask-HR when employee must self-capture photos in the HRM tab. */
function PresenceSilentFaceGate({
  employeeId,
  employeeName,
  clearBackdrop,
  onResult,
  onCancelled,
}: {
  employeeId: string;
  employeeName: string;
  clearBackdrop: boolean;
  onResult: (r: {
    verified: boolean;
    code: string;
    error?: string | null;
    similarity?: number | null;
  }) => void;
  onCancelled: () => void;
}) {
  const [mode, setMode] = React.useState<"loading" | "verify" | "blocked">("loading");
  const [blockMsg, setBlockMsg] = React.useState("");

  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const params = new URLSearchParams({
          employeeId,
          employeeName: employeeName || "",
        });
        const res = await fetch(`/api/biometric/status?${params}`, { cache: "no-store" });
        const data = await res.json();
        if (cancelled) return;
        if (data?.selfEnrollRequired && !data?.selfEnrollComplete) {
          setBlockMsg(
            "Complete self face enrollment in Interact HRM (5 photos after clock-in). HR does not enroll this for you.",
          );
          setMode("blocked");
          onResult({
            verified: false,
            code: "self_enroll_pending",
            error: "Complete self face enrollment first",
            similarity: null,
          });
          return;
        }
        if (!data?.enrolled) {
          setBlockMsg("Face not enrolled yet. Use self-enroll in HRM or ask HR if required.");
          setMode("blocked");
          onResult({
            verified: false,
            code: "not_enrolled",
            error: "Face not enrolled",
            similarity: null,
          });
          return;
        }
        setMode("verify");
      } catch {
        if (!cancelled) setMode("verify");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [employeeId, employeeName, onResult]);

  if (mode === "loading") {
    return (
      <div style={{ padding: 24, textAlign: "center", color: "#64748b" }}>
        Checking enrollment…
      </div>
    );
  }
  if (mode === "blocked") {
    return (
      <div style={{ padding: 24, maxWidth: 360, textAlign: "center", color: "#0f172a" }}>
        <p style={{ fontWeight: 700, marginBottom: 8 }}>Self face enrollment needed</p>
        <p style={{ fontSize: 14, color: "#475569", lineHeight: 1.45 }}>{blockMsg}</p>
      </div>
    );
  }

  return (
    <GuardIdleFaceVerifyModal
      employeeId={employeeId}
      employeeName={employeeName}
      clearBackdrop={clearBackdrop}
      onResult={onResult}
      onCancelled={onCancelled}
    />
  );
}

export default function PresenceSilentClient({
  initialEmployeeId,
  initialEmployeeName,
  initialCheckId,
  initialEmbed,
  warmOnly: initialWarmOnly,
}: Props) {
  const [employeeId, setEmployeeId] = React.useState(initialEmployeeId);
  const [employeeName, setEmployeeName] = React.useState(initialEmployeeName);
  const [checkId, setCheckId] = React.useState(initialCheckId);
  const [embed] = React.useState(initialEmbed);
  const [warmOnly, setWarmOnly] = React.useState(initialWarmOnly);
  const [ready, setReady] = React.useState(!initialWarmOnly && Boolean(initialEmployeeId));
  const [sessionKey, setSessionKey] = React.useState(0);
  const [status, setStatus] = React.useState(
    initialWarmOnly
      ? "Warming face engine…"
      : initialEmployeeId
        ? "Scanning…"
        : "Missing employeeId",
  );
  const doneRef = React.useRef(false);
  const uiReadySent = React.useRef(false);
  const checkIdRef = React.useRef(checkId);
  checkIdRef.current = checkId;

  const startCheck = React.useCallback((p: StartPayload) => {
    const eid = String(p.employeeId || "").trim();
    if (!eid) return;
    doneRef.current = false;
    uiReadySent.current = false;
    setWarmOnly(false);
    setEmployeeId(eid);
    setEmployeeName(String(p.employeeName || "").trim());
    setCheckId(p.checkId ? String(p.checkId) : null);
    setStatus("Scanning…");
    setReady(true);
    setSessionKey((k) => k + 1);
    void ensureFaceModelsLoaded().catch(() => undefined);
  }, []);

  React.useEffect(() => {
    const w = window as Window & {
      __hrmStartFaceCheck?: (p: StartPayload) => void;
      __hrmFaceModelsReady?: () => boolean;
    };
    w.__hrmStartFaceCheck = startCheck;
    w.__hrmFaceModelsReady = () => areFaceModelsLoaded();
    return () => {
      delete w.__hrmStartFaceCheck;
      delete w.__hrmFaceModelsReady;
    };
  }, [startCheck]);

  React.useEffect(() => {
    // Always warm models (including warm=1 agent idle page).
    void ensureFaceModelsLoaded()
      .then(() => {
        if (warmOnly) setStatus("Ready");
      })
      .catch(() => undefined);

    if (warmOnly) return;
    if (!employeeId) {
      void postToAgent(
        { cameraOk: false, atSeat: false, code: "error", error: "employeeId missing" },
        checkId,
      );
      return;
    }
    setReady(true);
  }, [warmOnly, employeeId, checkId]);

  React.useEffect(() => {
    if (!ready || !employeeId || uiReadySent.current) return;
    uiReadySent.current = true;
    const id = window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => postUiReady());
    });
    return () => window.cancelAnimationFrame(id);
  }, [ready, employeeId, sessionKey]);

  React.useEffect(() => {
    if (!embed) return;
    const html = document.documentElement;
    const body = document.body;
    html.style.background = "#ffffff";
    body.style.background = "#ffffff";
    body.style.margin = "0";
    html.style.height = "100%";
    body.style.height = "100%";
    body.style.overflow = "hidden";
  }, [embed]);

  const finish = React.useCallback(
    (payload: BridgeResult) => {
      if (doneRef.current) return;
      doneRef.current = true;
      setReady(false);
      setStatus(payload.atSeat ? "Present" : "Failed");
      void postToAgent(payload, checkIdRef.current);
    },
    [],
  );

  const shell = (
    <div
      style={{
        width: "100%",
        minHeight: "100%",
        boxSizing: "border-box",
        padding: "14px 16px 12px",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        textAlign: "center",
        fontFamily: "system-ui, sans-serif",
        color: "#0f172a",
        background: "#ffffff",
      }}
    >
      <div style={{ fontWeight: 800, fontSize: "1.02rem", marginBottom: 4 }}>Face Verification</div>
      <div style={{ fontSize: "0.82rem", color: "#64748b", marginBottom: 12 }}>{status}</div>
      {!warmOnly ? (
        <button
          type="button"
          onClick={() =>
            finish({
              cameraOk: true,
              atSeat: false,
              code: "cancelled",
              error: "Face verification cancelled",
            })
          }
          style={{
            marginTop: 8,
            padding: "8px 18px",
            borderRadius: 8,
            border: "1px solid #e2e8f0",
            background: "#fff",
            color: "#0f172a",
            cursor: "pointer",
            fontWeight: 600,
          }}
        >
          Cancel
        </button>
      ) : null}
    </div>
  );

  return (
    <div
      style={{
        margin: 0,
        height: embed ? "100%" : undefined,
        minHeight: embed ? "100%" : "100vh",
        width: embed ? "100%" : undefined,
        background: embed || warmOnly ? "#ffffff" : "rgba(15, 23, 42, 0.92)",
        display: "flex",
        alignItems: embed ? "stretch" : "center",
        justifyContent: embed ? "stretch" : "center",
        fontFamily: "system-ui, sans-serif",
        color: embed || warmOnly ? "#0f172a" : "#e2e8f0",
        overflow: embed ? "hidden" : undefined,
      }}
    >
      {ready && employeeId ? (
        <PresenceSilentFaceGate
          key={sessionKey}
          employeeId={employeeId}
          employeeName={employeeName || "Employee"}
          clearBackdrop={embed}
          onResult={(r) => {
            finish({
              cameraOk: true,
              atSeat: r.verified,
              code: r.code,
              error: r.error ?? null,
              similarity: r.similarity ?? null,
            });
          }}
          onCancelled={() => {
            finish({
              cameraOk: true,
              atSeat: false,
              code: "cancelled",
              error: "Face verification cancelled",
            });
          }}
        />
      ) : (
        shell
      )}
    </div>
  );
}
