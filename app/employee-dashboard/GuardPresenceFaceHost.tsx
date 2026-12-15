"use client";

import React from "react";
import { GuardIdleFaceVerifyModal } from "@/app/components/GuardIdleFaceVerifyModal";

type Challenge = {
  checkId: string;
  employeeId: string;
  employeeName: string;
};

/**
 * Optional in-page FaceVerify when a session is NOT agent-hosted.
 * Idle Guard (1.2.41+) uses its own topmost WebView — those sessions are skipped
 * by the API (agentHost) so camera works even if this tab is in the background.
 *
 * If self-enroll is required and photos are incomplete, never show FaceVerify
 * "Ask HR" — open employee self-capture instead.
 */
export function GuardPresenceFaceHost({
  employeeId,
  employeeName,
}: {
  employeeId: string;
  employeeName: string;
}) {
  const [challenge, setChallenge] = React.useState<Challenge | null>(null);
  const busyRef = React.useRef(false);
  const handledRef = React.useRef<string | null>(null);

  const finish = React.useCallback(
    async (
      ch: Challenge,
      payload: {
        cameraOk: boolean;
        atSeat: boolean;
        code: string;
        error?: string | null;
        similarity?: number | null;
      },
    ) => {
      if (busyRef.current) return;
      busyRef.current = true;
      handledRef.current = ch.checkId;
      try {
        await fetch("/api/biometric/presence-session", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ check_id: ch.checkId, result: payload }),
        });
      } catch {
        /* ignore */
      }
      setChallenge(null);
      busyRef.current = false;
    },
    [],
  );

  React.useEffect(() => {
    if (!employeeId || !/^\d+$/.test(employeeId)) return;

    let cancelled = false;
    let intervalId: number | undefined;
    let startId: number | undefined;
    const tick = async () => {
      if (cancelled || busyRef.current) return;
      try {
        const res = await fetch(
          `/api/biometric/presence-session?employeeId=${encodeURIComponent(employeeId)}`,
          { cache: "no-store" },
        );
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled || !data?.pending || !data?.check_id || !data?.start) return;
        const cid = String(data.check_id);
        if (handledRef.current === cid) return;

        const ch: Challenge = {
          checkId: cid,
          employeeId: String(data.employee_id || employeeId),
          employeeName: employeeName || "Employee",
        };

        // Self-enroll pending → employee must capture photos; skip FaceVerify Ask-HR.
        try {
          const stRes = await fetch(
            `/api/biometric/status?employeeId=${encodeURIComponent(ch.employeeId)}&employeeName=${encodeURIComponent(ch.employeeName)}`,
            { cache: "no-store" },
          );
          const st = await stRes.json();
          if (st?.selfEnrollRequired && !st?.selfEnrollComplete) {
            handledRef.current = cid;
            await finish(ch, {
              cameraOk: false,
              atSeat: false,
              code: "self_enroll_pending",
              error: "Complete self face enrollment first",
              similarity: null,
            });
            return;
          }
          if (!st?.enrolled) {
            // Not enrolled and no self-enroll flag — skip verify loop (would only say Ask HR).
            handledRef.current = cid;
            await finish(ch, {
              cameraOk: false,
              atSeat: false,
              code: "not_enrolled",
              error: "Face not enrolled",
              similarity: null,
            });
            return;
          }
        } catch {
          /* if status fails, fall through to FaceVerify */
        }

        setChallenge(ch);
      } catch {
        /* ignore */
      }
    };

    // Defer Guard polling so clock/menu/attendance APIs win the first paint.
    const start = () => {
      if (cancelled) return;
      void tick();
      intervalId = window.setInterval(tick, 2500);
    };
    const canIdle =
      typeof window !== "undefined" && "requestIdleCallback" in window;
    if (canIdle) {
      startId = window.requestIdleCallback(start, { timeout: 4000 });
    } else {
      startId = window.setTimeout(start, 2500);
    }
    return () => {
      cancelled = true;
      if (canIdle) {
        window.cancelIdleCallback(startId as number);
      } else if (startId !== undefined) {
        window.clearTimeout(startId);
      }
      if (intervalId !== undefined) window.clearInterval(intervalId);
    };
  }, [employeeId, employeeName, finish]);

  if (!challenge) return null;

  return (
    <GuardIdleFaceVerifyModal
      employeeId={challenge.employeeId}
      employeeName={challenge.employeeName || employeeName || "Employee"}
      clearBackdrop={false}
      onResult={(r) => {
        void finish(challenge, {
          cameraOk: true,
          atSeat: r.verified,
          code: r.code,
          error: r.error ?? null,
          similarity: r.similarity ?? null,
        });
      }}
      onCancelled={() => {
        void finish(challenge, {
          cameraOk: true,
          atSeat: false,
          code: "cancelled",
          error: "Face verification cancelled",
        });
      }}
    />
  );
}
