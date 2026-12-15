"use client";

import React from "react";
import type { BiometricAction } from "@/lib/face-types";
import { FaceVerifyModal } from "@/app/components/FaceVerifyModal";
import { ensureFaceModelsLoaded } from "@/lib/face-client-engine";
import { toastInfo } from "@/lib/app-toast";
import { notifyOpenFaceSelfEnroll } from "@/lib/ui-sync/breakPrayerDataRefresh";

type PendingAction = {
  action: BiometricAction;
  callback: (biometricToken: string | null) => void | Promise<void>;
};

type BioStatus = {
  enforcementRequired: boolean;
  connected: boolean;
  enrolled: boolean;
  enrollmentCount: number;
  descriptorCount: number;
  needsDescriptorRefresh: boolean;
  /** Admin required self-capture; clock-in must not be blocked for this. */
  selfEnrollRequired: boolean;
  selfEnrollComplete: boolean;
  allowClockInWithoutFace: boolean;
  loading: boolean;
};

const ACTION_LABELS: Record<BiometricAction, string> = {
  clock_in: "Clock In",
  clock_out: "Clock Out",
  break_start: "Start Break",
  break_end: "End Break",
  prayer_start: "Start Prayer",
  prayer_end: "End Prayer",
  refreshment_start: "Start Rest Room Break",
  refreshment_end: "End Rest Room Break",
  meeting_start: "Start Meeting",
  meeting_end: "End Meeting",
};

export type VerifyModalCloseReason = "cancel" | "success";

type BiometricGateOptions = {
  onVerifyOpen?: (action: BiometricAction) => void;
  onVerifyClose?: (action: BiometricAction | null, reason: VerifyModalCloseReason) => void;
};

export function useBiometricGate(
  employeeId: string,
  employeeName: string,
  options: BiometricGateOptions = {}
) {
  const [bioStatus, setBioStatus] = React.useState<BioStatus>({
    enforcementRequired: false,
    connected: false,
    enrolled: false,
    enrollmentCount: 0,
    descriptorCount: 0,
    needsDescriptorRefresh: false,
    selfEnrollRequired: false,
    selfEnrollComplete: false,
    allowClockInWithoutFace: false,
    loading: true,
  });
  const [pending, setPending] = React.useState<PendingAction | null>(null);
  const [modalOpen, setModalOpen] = React.useState(false);
  const [faceEngineReady, setFaceEngineReady] = React.useState(false);
  const pendingRef = React.useRef<PendingAction | null>(null);
  const bioStatusRef = React.useRef(bioStatus);
  bioStatusRef.current = bioStatus;

  const refreshStatus = React.useCallback(async () => {
    if (!employeeId) {
      setBioStatus({
        enforcementRequired: false,
        connected: false,
        enrolled: false,
        enrollmentCount: 0,
        descriptorCount: 0,
        needsDescriptorRefresh: false,
        selfEnrollRequired: false,
        selfEnrollComplete: false,
        allowClockInWithoutFace: false,
        loading: false,
      });
      return;
    }
    try {
      const params = new URLSearchParams({
        employeeId,
        employeeName: employeeName || "",
      });
      const res = await fetch(`/api/biometric/status?${params}`, { cache: "no-store" });
      const data = await res.json();
      const selfEnrollRequired = Boolean(data.selfEnrollRequired);
      const selfEnrollComplete = Boolean(data.selfEnrollComplete);
      const allowClockInWithoutFace = Boolean(
        data.allowClockInWithoutFace ??
          (selfEnrollRequired && !selfEnrollComplete),
      );
      setBioStatus({
        enforcementRequired: Boolean(data.enforcementRequired ?? data.enabled),
        connected: Boolean(data.connected ?? true),
        enrolled: Boolean(data.enrolled),
        enrollmentCount: Number(data.enrollmentCount ?? 0),
        descriptorCount: Number(data.descriptorCount ?? 0),
        needsDescriptorRefresh: Boolean(data.needsDescriptorRefresh),
        selfEnrollRequired,
        selfEnrollComplete,
        allowClockInWithoutFace,
        loading: false,
      });
    } catch {
      setBioStatus((prev) => ({ ...prev, loading: false }));
    }
  }, [employeeId, employeeName]);

  React.useEffect(() => {
    // Defer biometric status so clock/attendance APIs win first paint on reload.
    let idleId: number | undefined;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
      void refreshStatus();
    };
    if (typeof window !== "undefined" && "requestIdleCallback" in window) {
      idleId = window.requestIdleCallback(run, { timeout: 1800 });
    } else {
      timeoutId = setTimeout(run, 400);
    }
    return () => {
      if (idleId !== undefined && typeof window !== "undefined" && "cancelIdleCallback" in window) {
        window.cancelIdleCallback(idleId);
      }
      if (timeoutId) clearTimeout(timeoutId);
    };
  }, [refreshStatus]);

  // Idle-preload models after enroll status is known so Break/Clock open faster.
  // Avoid blocking first paint — wait until bio status settles, then warm engine.
  React.useEffect(() => {
    if (!employeeId) {
      setFaceEngineReady(false);
      return;
    }
    if (bioStatus.loading || !bioStatus.enforcementRequired || !bioStatus.enrolled) {
      return;
    }
    let cancelled = false;
    const idle =
      typeof window !== "undefined" && "requestIdleCallback" in window
        ? (window as Window & {
            requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => number;
          }).requestIdleCallback
        : null;
    const start = () => {
      void ensureFaceModelsLoaded().then(() => {
        if (!cancelled) setFaceEngineReady(true);
      });
    };
    const id = idle
      ? idle(start, { timeout: 2500 })
      : window.setTimeout(start, 1200);
    return () => {
      cancelled = true;
      if (idle && typeof id === "number") {
        (
          window as Window & { cancelIdleCallback?: (n: number) => void }
        ).cancelIdleCallback?.(id);
      } else {
        window.clearTimeout(id as number);
      }
    };
  }, [
    employeeId,
    bioStatus.loading,
    bioStatus.enforcementRequired,
    bioStatus.enrolled,
  ]);

  const onVerifyOpenRef = React.useRef(options.onVerifyOpen);
  const onVerifyCloseRef = React.useRef(options.onVerifyClose);
  onVerifyOpenRef.current = options.onVerifyOpen;
  onVerifyCloseRef.current = options.onVerifyClose;

  const openVerifyModal = React.useCallback(
    (action: BiometricAction, callback: (biometricToken: string | null) => void | Promise<void>) => {
      const item = { action, callback };
      pendingRef.current = item;
      setPending(item);
      setModalOpen(true);
      onVerifyOpenRef.current?.(action);
    },
    []
  );

  const runWithVerify = React.useCallback(
    (action: BiometricAction, callback: (biometricToken: string | null) => void | Promise<void>) => {
      const proceed = (status: BioStatus) => {
        // Self-enroll: always allow Clock In without face verify. Modal opens after
        // attendance saves (FaceSelfEnrollWidget), not before.
        if (action === "clock_in" && status.allowClockInWithoutFace) {
          void callback(null);
          return;
        }

        // If enforcement is on but models are still downloading, do NOT block the
        // click — the verify modal starts the camera and loads the engine in
        // parallel, showing its own "Loading face engine…" state.
        if (status.enforcementRequired && !faceEngineReady) {
          void ensureFaceModelsLoaded().then(() => setFaceEngineReady(true));
        }

        if (!status.enforcementRequired) {
          void callback(null);
          return;
        }

        if (!status.enrolled) {
          if (status.selfEnrollRequired && !status.selfEnrollComplete) {
            // Employee enrolls themselves — never "Ask HR", never FaceVerify modal.
            if (action === "clock_in") {
              void callback(null);
              return;
            }
            notifyOpenFaceSelfEnroll();
            toastInfo(
              "Capture your 5 face photos first (self-enroll). HR does not enroll this for you.",
            );
            return;
          }
          if (status.needsDescriptorRefresh || status.enrollmentCount >= 3) {
            toastInfo(
              "Your photos are saved but face profiles need a one-time refresh. Ask HR to open Admin → Face Enrollment, select your name — it will auto-update in a few seconds."
            );
          } else {
            toastInfo(
              `Your face is not enrolled (${status.descriptorCount}/3 profiles). Ask HR at Admin → Face Enrollment to add 3+ clear front-face photos.`
            );
          }
          return;
        }

        openVerifyModal(action, callback);
      };

      const current = bioStatusRef.current;
      if (current.loading) {
        // Await status instead of toast-blocking the first click on slow staging.
        void refreshStatus().then(() => proceed(bioStatusRef.current));
        return;
      }

      proceed(current);
    },
    [faceEngineReady, openVerifyModal, refreshStatus]
  );

  const handleVerified = React.useCallback(async (token: string) => {
    const current = pendingRef.current;
    const action = current?.action ?? null;
    setModalOpen(false);
    setPending(null);
    pendingRef.current = null;
    onVerifyCloseRef.current?.(action, "success");
    if (current) await current.callback(token);
  }, []);

  const handleClose = React.useCallback(() => {
    const action = pendingRef.current?.action ?? null;
    setModalOpen(false);
    setPending(null);
    pendingRef.current = null;
    onVerifyCloseRef.current?.(action, "cancel");
  }, []);

  const gateModal =
    modalOpen && pending ? (
      <FaceVerifyModal
        open
        action={pending.action}
        actionLabel={ACTION_LABELS[pending.action]}
        employeeId={employeeId}
        employeeName={employeeName}
        onVerified={handleVerified}
        onClose={handleClose}
      />
    ) : null;

  return {
    runWithVerify,
    gateModal,
    modalOpen,
    bioStatusLoading: bioStatus.loading,
    bioEnforcementRequired: bioStatus.enforcementRequired,
    faceEngineReady,
    refreshBioStatus: refreshStatus,
  };
}
