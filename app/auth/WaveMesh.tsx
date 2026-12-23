"use client";

import React, { useEffect, useRef } from "react";
import styles from "./login.module.css";

type Key = [number, number];

const FRAME_MS = 1000 / 30;

function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n));
}

function smooth(t: number) {
  return t * t * (3 - 2 * t);
}

function smoothstep(edge0: number, edge1: number, x: number) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function sample(u: number, keys: Key[]) {
  if (u <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i += 1) {
    if (u <= keys[i][0]) {
      const [u0, v0] = keys[i - 1];
      const [u1, v1] = keys[i];
      const t = smooth((u - u0) / (u1 - u0));
      return v0 + (v1 - v0) * t;
    }
  }
  return keys[keys.length - 1][1];
}

const MAIN_Y: Key[] = [
  [-0.08, 0.57],
  [0.14, 0.61],
  [0.3, 0.68],
  [0.46, 0.6],
  [0.6, 0.5],
  [0.74, 0.4],
  [0.9, 0.28],
  [1.12, 0.16],
];

const MAIN_W: Key[] = [
  [-0.08, 0.07],
  [0.24, 0.095],
  [0.44, 0.125],
  [0.62, 0.17],
  [0.8, 0.24],
  [1.12, 0.34],
];

const LOW_Y: Key[] = [
  [-0.06, 0.76],
  [0.18, 0.8],
  [0.36, 0.84],
  [0.54, 0.76],
  [0.72, 0.66],
  [0.9, 0.56],
  [1.1, 0.48],
];

const LOW_W: Key[] = [
  [-0.06, 0.05],
  [0.28, 0.065],
  [0.56, 0.085],
  [0.8, 0.12],
  [1.08, 0.16],
];

type Ribbon = {
  cols: number;
  rows: number;
  xs: Float32Array;
  ys: Float32Array;
};

function makeRibbon(cols: number, rows: number): Ribbon {
  return { cols, rows, xs: new Float32Array(cols * rows), ys: new Float32Array(cols * rows) };
}

function paintBackground(ctx: CanvasRenderingContext2D, width: number, height: number) {
  ctx.fillStyle = "#050814";
  ctx.fillRect(0, 0, width, height);

  const glow = ctx.createRadialGradient(width * 0.7, height * 0.42, 30, width * 0.66, height * 0.46, width * 0.5);
  glow.addColorStop(0, "rgba(64, 132, 184, 0.18)");
  glow.addColorStop(1, "rgba(5, 8, 20, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);

  for (let i = 0; i < 48; i += 1) {
    const x = (((i * 137) % 997) / 997) * width;
    const y = (((i * 89) % 991) / 991) * height;
    ctx.fillStyle = `rgba(196, 220, 238, ${0.16 + (i % 4) * 0.06})`;
    ctx.fillRect(x, y, i % 6 === 0 ? 1.4 : 0.8, i % 6 === 0 ? 1.4 : 0.8);
  }
}

function buildRibbon(
  ribbon: Ribbon,
  width: number,
  height: number,
  time: number,
  mouseX: number,
  mouseY: number,
  energy: number,
  yKeys: Key[],
  wKeys: Key[],
  phase: number,
) {
  const { cols, rows, xs, ys } = ribbon;
  const u0 = -0.04;
  const u1 = 1.06;

  for (let c = 0; c < cols; c += 1) {
    const u = u0 + (c / (cols - 1)) * (u1 - u0);
    const idle = Math.sin(u * 4.2 + time * 0.45 + phase) * 0.01;
    const base = sample(u, yKeys) + idle;
    const pull = Math.exp(-Math.pow((u - mouseX) * 3.4, 2));
    const follow = pull * (mouseY - base) * 0.32;
    const ripple = Math.sin((u - mouseX) * 18 - time * 2.4 + phase) * pull * (0.014 + energy * 0.055);
    const cy = (base + follow + ripple) * height;
    const sail = smoothstep(0.4, 1.02, u);
    const half = sample(u, wKeys) * height;
    const lift = sail * height * 0.3;
    const sway = Math.sin(time * 0.35 + u * 2.4 + phase) * 4;
    const xShift = sway + pull * (mouseX - u) * 16;
    const yShift = pull * (mouseY - 0.5) * height * 0.04;
    const xBase = u * width + xShift;

    for (let r = 0; r < rows; r += 1) {
      const v = r / (rows - 1) - 0.5;
      const i = r * cols + c;
      xs[i] = xBase + v * (10 + sail * 26);
      ys[i] = cy + v * half * 2 - v * lift + yShift;
    }
  }
}

function strokeRibbon(ctx: CanvasRenderingContext2D, ribbon: Ribbon, alpha: number) {
  const { cols, rows, xs, ys } = ribbon;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  ctx.beginPath();
  ctx.lineWidth = 0.8;
  ctx.strokeStyle = `rgba(168, 206, 230, ${alpha * 0.42})`;
  for (let c = 0; c < cols; c += 1) {
    for (let r = 0; r < rows; r += 1) {
      const i = r * cols + c;
      if (r === 0) ctx.moveTo(xs[i], ys[i]);
      else ctx.lineTo(xs[i], ys[i]);
    }
  }
  ctx.stroke();

  ctx.beginPath();
  ctx.lineWidth = 0.95;
  ctx.strokeStyle = `rgba(176, 212, 234, ${alpha * 0.62})`;
  for (let r = 3; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const i = r * cols + c;
      if (c === 0) ctx.moveTo(xs[i], ys[i]);
      else ctx.lineTo(xs[i], ys[i]);
    }
  }
  ctx.stroke();

  ctx.beginPath();
  ctx.lineWidth = 1.45;
  ctx.strokeStyle = `rgba(226, 242, 255, ${Math.min(0.95, alpha + 0.12)})`;
  for (let r = 0; r < 3; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const i = r * cols + c;
      if (c === 0) ctx.moveTo(xs[i], ys[i]);
      else ctx.lineTo(xs[i], ys[i]);
    }
  }
  ctx.stroke();
}

export function WaveMesh() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { alpha: false, desynchronized: true });
    if (!ctx) return;

    const background = document.createElement("canvas");
    const bg = background.getContext("2d", { alpha: false });
    if (!bg) return;

    const low = makeRibbon(56, 12);
    const main = makeRibbon(80, 22);

    let frame = 0;
    let lastDraw = 0;
    let width = 0;
    let height = 0;
    let mouseX = 0.62;
    let mouseY = 0.46;
    let targetX = mouseX;
    let targetY = mouseY;
    let energy = 0;
    let lastX = mouseX;
    let lastY = mouseY;
    let running = true;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = width;
      canvas.height = height;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      background.width = width;
      background.height = height;
      paintBackground(bg, width, height);
    };

    const onMove = (event: PointerEvent) => {
      targetX = event.clientX / Math.max(window.innerWidth, 1);
      targetY = event.clientY / Math.max(window.innerHeight, 1);
      energy = clamp(energy + Math.hypot(targetX - lastX, targetY - lastY) * 7, 0, 1.5);
      lastX = targetX;
      lastY = targetY;
    };

    const slideHidden = () =>
      canvas.parentElement?.closest("[aria-hidden='true']") != null;

    const draw = (now: number) => {
      if (!running) return;
      frame = window.requestAnimationFrame(draw);
      if (document.hidden || slideHidden()) return;
      if (!reduce && now - lastDraw < FRAME_MS) return;
      lastDraw = now;

      mouseX += (targetX - mouseX) * 0.12;
      mouseY += (targetY - mouseY) * 0.12;
      energy *= 0.9;

      ctx.drawImage(background, 0, 0);
      const time = reduce ? 0.7 : now * 0.001;
      buildRibbon(low, width, height, time, mouseX, mouseY, energy, LOW_Y, LOW_W, 1.4);
      buildRibbon(main, width, height, time, mouseX, mouseY, energy, MAIN_Y, MAIN_W, 0);
      strokeRibbon(ctx, low, 0.58);
      strokeRibbon(ctx, main, 0.84);

      if (reduce) {
        running = false;
        window.cancelAnimationFrame(frame);
      }
    };

    const onVisibility = () => {
      if (!document.hidden && !reduce && running) lastDraw = 0;
    };

    resize();
    window.addEventListener("resize", resize);
    window.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    frame = window.requestAnimationFrame(draw);

    return () => {
      running = false;
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return <canvas ref={canvasRef} className={styles.waveCanvas} aria-hidden />;
}
