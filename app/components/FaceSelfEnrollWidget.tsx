"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  descriptorToJson,
  ensureFaceModelsLoaded,
  ensureFaceWarmUp,
  prefetchFaceModelAssets,
  preloadFaceRuntime,
  scanVideoFrameForSelfEnroll,
} from "@/lib/face-client-engine";
import { enrollmentPhotoApiUrl } from "@/lib/enrollment-photo-url";
import {
  ATTENDANCE_DATA_CHANGED,
  BREAK_DATA_CHANGED,
  MEETING_DATA_CHANGED,
  OPEN_FACE_SELF_ENROLL,
  PRAYER_DATA_CHANGED,
  REFRESHMENT_DATA_CHANGED,
} from "@/lib/ui-sync/breakPrayerDataRefresh";
import { RECOMMENDED_ENROLLMENT_MAX } from "@/lib/face-types";
import styles from "./face-self-enroll.module.css";

type PhotoRow = {
  id: number;
  local_path: string | null;
  source?: string;
  created_at?: string;
};

/** After Close, wait this long then prompt again until 5 photos are done. */
const SNOOZE_MS = 90_000;
/** While enrollment still needed, re-check even if no clock/break event fired. */
const POLL_MS = 45_000;

const POSE_STEPS = [
  {
    label: "Look straight at the camera",
                hint: "Front face · eyes open · keep shoulders in frame",
  },
  {
    label: "Turn slightly to your left",
    hint: "Keep both eyes visible · small turn only",
  },
  {
    label: "Turn slightly to your right",
    hint: "Keep both eyes visible · small turn only",
  },
  {
    label: "Look straight again",
    hint: "Front face · good lighting on your face",
  },
  {
    label: "One more front capture",
    hint: "Hold steady · face the camera fully",
  },
] as const;

const LIVE_GUIDES = [
  "Face the camera — no side profile",
  "Even light on your face (avoid strong backlight)",
  "Remove sunglasses / mask if possible",
  "Only one person in frame",
  "Hold phone/laptop steady while capturing",
];

export function FaceSelfEnrollWidget({ employeeId }: { employeeId: string }) {
  const [mounted, setMounted] = useState(false);
  const [visible, setVisible] = useState(false);
  const [photos, setPhotos] = useState<PhotoRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [doneMsg, setDoneMsg] = useState("");
  const [cameraReady, setCameraReady] = useState(false);
  const [modelsReady, setModelsReady] = useState(false);
  const [needsEnrollment, setNeedsEnrollment] = useState(false);

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const captureCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const dismissedUntilRef = useRef(0);
  const snoozeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const completeRef = useRef(false);
  const modelsPrefetchStartedRef = useRef(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCameraReady(false);
  }, []);

  const clearSnoozeTimer = useCallback(() => {
    if (snoozeTimerRef.current) {
      clearTimeout(snoozeTimerRef.current);
      snoozeTimerRef.current = null;
    }
  }, []);

  const startCamera = useCallback(async () => {
    stopCamera();
    try {
      // Landscape ideal — portrait/cover combo made the face look overly zoomed-in.
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: "user",
          width: { ideal: 640 },
          height: { ideal: 480 },
        },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraReady(true);
    } catch {
      setError("Camera permission needed to capture your face.");
      setCameraReady(false);
    }
  }, [stopCamera]);

  const refresh = useCallback(async () => {
    const id = String(employeeId || "").trim();
    if (!id) {
      setVisible(false);
      setNeedsEnrollment(false);
      return;
    }
    try {
      const res = await fetch(
        `/api/face-self-enroll?employeeId=${encodeURIComponent(id)}`,
        { cache: "no-store" },
      );
      const data = await res.json();
      if (!data.success) {
        setVisible(false);
        setNeedsEnrollment(false);
        return;
      }
      setPhotos(Array.isArray(data.photos) ? data.photos : []);
      const needs = Boolean(data.needsEnrollment);
      setNeedsEnrollment(needs);
      if (!needs) {
        completeRef.current = true;
        dismissedUntilRef.current = 0;
        clearSnoozeTimer();
      }

      const apiShow = Boolean(data.showModal);
      const snoozed = Date.now() < dismissedUntilRef.current;
      const show = apiShow && !snoozed && !completeRef.current;
      setVisible(show);
      if (!show) {
        setError("");
        if (!apiShow) setDoneMsg("");
      }
    } catch {
      setVisible(false);
    }
  }, [employeeId, clearSnoozeTimer]);

  useEffect(() => {
    completeRef.current = false;
    dismissedUntilRef.current = 0;
    clearSnoozeTimer();
    void refresh();
  }, [refresh, clearSnoozeTimer]);

  useEffect(() => {
    const onChanged = () => {
      void refresh();
    };
    const onForceOpen = () => {
      // Employee must capture their own photos — clear snooze and re-check now.
      completeRef.current = false;
      dismissedUntilRef.current = 0;
      clearSnoozeTimer();
      void refresh();
    };
    const events = [
      ATTENDANCE_DATA_CHANGED,
      BREAK_DATA_CHANGED,
      PRAYER_DATA_CHANGED,
      REFRESHMENT_DATA_CHANGED,
      MEETING_DATA_CHANGED,
    ];
    for (const ev of events) window.addEventListener(ev, onChanged);
    window.addEventListener(OPEN_FACE_SELF_ENROLL, onForceOpen);
    return () => {
      for (const ev of events) window.removeEventListener(ev, onChanged);
      window.removeEventListener(OPEN_FACE_SELF_ENROLL, onForceOpen);
    };
  }, [refresh, clearSnoozeTimer]);

  // Keep checking while enrollment still required (admin turned on mid-shift, etc.).
  useEffect(() => {
    if (!needsEnrollment || completeRef.current) return;
    const id = window.setInterval(() => {
      void refresh();
    }, POLL_MS);
    return () => window.clearInterval(id);
  }, [needsEnrollment, refresh]);

  // Prefetch TF + weights as soon as we know enroll is needed (before modal opens).
  useEffect(() => {
    if (!needsEnrollment || completeRef.current) return;
    if (modelsPrefetchStartedRef.current) return;
    modelsPrefetchStartedRef.current = true;
    preloadFaceRuntime();
    prefetchFaceModelAssets();
    void ensureFaceModelsLoaded()
      .then(() => ensureFaceWarmUp())
      .then(() => setModelsReady(true))
      .catch(() => {
        /* modal path will surface error */
      });
  }, [needsEnrollment]);

  useEffect(() => {
    if (!visible) {
      stopCamera();
      return;
    }
    let cancelled = false;
    void (async () => {
      // Camera + models in parallel (was serial → long "Loading…" before first Capture).
      const modelsP = (async () => {
        try {
          await ensureFaceModelsLoaded();
          await ensureFaceWarmUp();
          if (!cancelled) setModelsReady(true);
        } catch {
          if (!cancelled) {
            setError("Face models failed to load. Refresh and retry.");
          }
        }
      })();
      const camP = startCamera();
      await Promise.all([modelsP, camP]);
    })();
    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [visible, startCamera, stopCamera]);

  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [visible]);

  useEffect(() => () => clearSnoozeTimer(), [clearSnoozeTimer]);

  const dismissForNow = () => {
    if (busy) return;
    setVisible(false);
    setError("");
    stopCamera();
    dismissedUntilRef.current = Date.now() + SNOOZE_MS;
    clearSnoozeTimer();
    snoozeTimerRef.current = setTimeout(() => {
      snoozeTimerRef.current = null;
      void refresh();
    }, SNOOZE_MS);
  };

  const capture = async () => {
    if (busy || !cameraReady || !modelsReady || !videoRef.current) return;
    if (photos.length >= RECOMMENDED_ENROLLMENT_MAX) return;
    setBusy(true);
    setError("");
    try {
      const video = videoRef.current;
      // Fast path: one detector pass (not multi-region + scanBlob ladder).
      // Descriptor comes from the same mirrored crop used for live preview.
      const scan = await scanVideoFrameForSelfEnroll(video);
      if (scan.status !== "ok") {
        setError(
          scan.status === "multiple"
            ? "Only one person should be in the frame."
            : "No clear face found — face the camera and improve lighting.",
        );
        return;
      }

      const maxW = 480;
      const vw = video.videoWidth || 480;
      const vh = video.videoHeight || 640;
      const scale = Math.min(1, maxW / Math.max(vw, 1));
      const cw = Math.max(160, Math.round(vw * scale));
      const ch = Math.max(160, Math.round(vh * scale));

      const canvas = captureCanvasRef.current || document.createElement("canvas");
      captureCanvasRef.current = canvas;
      canvas.width = cw;
      canvas.height = ch;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        setError("Capture failed.");
        return;
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      // Mirror to match preview
      ctx.translate(cw, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(video, 0, 0, cw, ch);
      ctx.setTransform(1, 0, 0, 1, 0, 0);

      const blob: Blob | null = await new Promise((resolve) =>
        canvas.toBlob((b) => resolve(b), "image/jpeg", 0.85),
      );
      if (!blob) {
        setError("Could not create photo.");
        return;
      }

      const form = new FormData();
      form.append("employee_id", String(employeeId));
      form.append("file", blob, "self-enroll.jpg");
      form.append(
        "descriptor",
        JSON.stringify(descriptorToJson(scan.descriptor)),
      );
      form.append("source", "webcam");

      const res = await fetch("/api/face-self-enroll", {
        method: "POST",
        body: form,
      });
      const data = await res.json();
      if (!data.success) {
        setError(data.error || "Save failed.");
        return;
      }
      setPhotos(Array.isArray(data.photos) ? data.photos : []);
      if (data.complete) {
        completeRef.current = true;
        setNeedsEnrollment(false);
        dismissedUntilRef.current = 0;
        clearSnoozeTimer();
        setDoneMsg("All 5 photos saved. HR will activate face verification later.");
        setTimeout(() => {
          setVisible(false);
          stopCamera();
        }, 1600);
      }
    } catch {
      setError("Capture failed. Check camera and try again.");
    } finally {
      setBusy(false);
    }
  };

  const removePhoto = async (photoId: number) => {
    if (busy) return;
    setBusy(true);
    setError("");
    setDoneMsg("");
    try {
      const res = await fetch(
        `/api/face-self-enroll/photo?id=${photoId}&employeeId=${encodeURIComponent(String(employeeId))}`,
        { method: "DELETE" },
      );
      const data = await res.json();
      if (!data.success) {
        setError(data.error || "Delete failed.");
        return;
      }
      completeRef.current = false;
      dismissedUntilRef.current = 0;
      clearSnoozeTimer();
      await refresh();
    } catch {
      setError("Delete failed.");
    } finally {
      setBusy(false);
    }
  };

  if (!mounted || !visible) return null;

  const stepIndex = Math.min(photos.length, POSE_STEPS.length - 1);
  const pose = POSE_STEPS[stepIndex];
  const slots = Array.from({ length: RECOMMENDED_ENROLLMENT_MAX }, (_, i) => photos[i] || null);

  return createPortal(
    <div className={styles.overlay} role="dialog" aria-modal="true" aria-labelledby="face-self-enroll-title">
      <div className={styles.modal}>
        <div className={styles.head}>
          <h2 id="face-self-enroll-title" className={styles.title}>
            Enroll your face (self)
          </h2>
          <p className={styles.sub}>
            Capture <strong>5 clear photos</strong> yourself. Face the camera · even light · one
            person. Admin activates verification later.
          </p>
        </div>

        <div className={styles.main}>
          <div className={styles.viewport}>
            <video ref={videoRef} className={styles.video} playsInline muted autoPlay />
          </div>

          <div className={styles.side}>
            <div className={styles.poseCard}>
              <p className={styles.poseTitle}>
                Photo {Math.min(photos.length + 1, RECOMMENDED_ENROLLMENT_MAX)} of{" "}
                {RECOMMENDED_ENROLLMENT_MAX}: {pose.label}
              </p>
              <p className={styles.poseHint}>{pose.hint}</p>
            </div>

            <ul className={styles.guideList}>
              {LIVE_GUIDES.map((g) => (
                <li key={g}>{g}</li>
              ))}
            </ul>

            <p className={styles.progress}>
              Saved {photos.length}/{RECOMMENDED_ENROLLMENT_MAX}
              {!modelsReady
                ? " · Preparing face engine…"
                : !cameraReady
                  ? " · Starting camera…"
                  : " · Ready"}
            </p>

            <div className={styles.thumbs}>
              {slots.map((p, i) => (
                <div
                  key={p ? `p-${p.id}` : `empty-${i}`}
                  className={`${styles.thumb} ${p ? styles.thumbFilled : ""}`}
                >
                  {p ? (
                    <>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        className={styles.thumbImg}
                        src={enrollmentPhotoApiUrl(p.id)}
                        alt={`Enrollment ${i + 1}`}
                      />
                      <button
                        type="button"
                        className={styles.thumbDel}
                        disabled={busy}
                        aria-label={`Delete photo ${i + 1}`}
                        onClick={() => void removePhoto(p.id)}
                      >
                        ×
                      </button>
                    </>
                  ) : (
                    <div className={styles.thumbEmpty}>{i + 1}</div>
                  )}
                </div>
              ))}
            </div>

            {error ? <p className={styles.error}>{error}</p> : null}
            {doneMsg ? <p className={styles.done}>{doneMsg}</p> : null}

            <div className={styles.actions}>
              <button
                type="button"
                className={styles.btnPrimary}
                disabled={
                  busy ||
                  !cameraReady ||
                  !modelsReady ||
                  photos.length >= RECOMMENDED_ENROLLMENT_MAX
                }
                onClick={() => void capture()}
              >
                {busy ? "Saving…" : "Capture photo"}
              </button>
              <button
                type="button"
                className={styles.btnGhost}
                disabled={busy}
                onClick={() => void startCamera()}
              >
                Retry cam
              </button>
            </div>
          </div>
        </div>

        <div className={styles.footer}>
          <button
            type="button"
            className={styles.btnClose}
            disabled={busy}
            onClick={dismissForNow}
          >
            Close
          </button>
          <p className={styles.closeHint}>
            You can close for now — this will ask again until all 5 photos are saved.
          </p>
        </div>
      </div>
    </div>,
    document.body,
  );
}
