"use client";

import React, { useEffect, useRef } from "react";
import styles from "./login.module.css";

const FRAME_MS = 1000 / 30;
const COLS = 64;
const ROWS = 18;

function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n));
}

function smoothstep(edge0: number, edge1: number, x: number) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

type Ribbon = {
  cols: number;
  rows: number;
  xs: Float32Array;
  ys: Float32Array;
  shade: Float32Array;
};

function makeRibbon(cols: number, rows: number): Ribbon {
  const n = cols * rows;
  return {
    cols,
    rows,
    xs: new Float32Array(n),
    ys: new Float32Array(n),
    shade: new Float32Array(n),
  };
}

function paintBackground(ctx: CanvasRenderingContext2D, width: number, height: number) {
  ctx.fillStyle = "#04070f";
  ctx.fillRect(0, 0, width, height);

  const glow = ctx.createRadialGradient(
    width * 0.62,
    height * 0.48,
    40,
    width * 0.58,
    height * 0.5,
    width * 0.52,
  );
  glow.addColorStop(0, "rgba(56, 120, 176, 0.16)");
  glow.addColorStop(1, "rgba(4, 7, 15, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);

  for (let i = 0; i < 56; i += 1) {
    const x = (((i * 149) % 997) / 997) * width;
    const y = (((i * 97) % 991) / 991) * height;
    ctx.fillStyle = `rgba(186, 214, 236, ${0.12 + (i % 5) * 0.05})`;
    const size = i % 7 === 0 ? 1.5 : 0.8;
    ctx.fillRect(x, y, size, size);
  }
}

function spine(
  u: number,
  time: number,
  mouseX: number,
  mouseY: number,
  energy: number,
  yLift: number,
) {
  const x = -0.18 + u * 1.36;
  const sweep =
    0.66
    + 0.1 * Math.sin(u * Math.PI * 1.15 + 0.35)
    - 0.06 * smoothstep(0.1, 0.38, u)
    - 0.24 * smoothstep(0.46, 0.94, u);
  const idle = Math.sin(u * 4.4 + time * 0.34) * 0.012;
  const pull = Math.exp(-Math.pow((u - mouseX) * 3.2, 2));
  const y =
    sweep
    + idle
    + yLift
    + pull * (mouseY - sweep) * 0.16
    + Math.sin((u - mouseX) * 12 - time * 1.9) * pull * (0.008 + energy * 0.03);
  const z =
    0.3
    + 0.22 * (1 - smoothstep(0.05, 0.4, u))
    + 0.12 * smoothstep(0.7, 1, u)
    - 0.14 * Math.sin(Math.PI * clamp(u, 0, 1));
  return { x, y, z };
}

function twistAt(u: number, time: number, phase: number) {
  return (
    0.16
    + 1.05 * smoothstep(0.28, 0.62, u)
    - 0.42 * smoothstep(0.68, 0.98, u)
    + Math.sin(time * 0.24 + u * 1.8 + phase) * 0.035
    + phase * 0.1
  );
}

function widthAt(u: number, scale: number) {
  return scale * (0.2 + 0.05 * smoothstep(0, 0.32, u) + 0.08 * smoothstep(0.5, 1, u));
}

function buildRibbon(
  ribbon: Ribbon,
  width: number,
  height: number,
  time: number,
  mouseX: number,
  mouseY: number,
  energy: number,
  yLift: number,
  widthScale: number,
  phase: number,
) {
  const { cols, rows, xs, ys, shade } = ribbon;

  for (let c = 0; c < cols; c += 1) {
    const u = c / (cols - 1);
    const here = spine(u, time, mouseX, mouseY, energy, yLift);
    const next = spine(Math.min(1, u + 0.016), time, mouseX, mouseY, energy, yLift);
    let tx = next.x - here.x;
    let ty = next.y - here.y;
    let tz = next.z - here.z;
    const tLen = Math.hypot(tx, ty, tz) || 1;
    tx /= tLen;
    ty /= tLen;
    tz /= tLen;

    let sx = ty;
    let sy = -tx;
    let sz = 0;
    const sLen = Math.hypot(sx, sy, sz) || 1;
    sx /= sLen;
    sy /= sLen;
    sz /= sLen;

    const twist = twistAt(u, time, phase);
    const cos = Math.cos(twist);
    const sin = Math.sin(twist);
    const cx = ty * sz - tz * sy;
    const cy = tz * sx - tx * sz;
    const cz = tx * sy - ty * sx;
    const rx = sx * cos + cx * sin;
    const ry = sy * cos + cy * sin;
    const rz = sz * cos + cz * sin;

    const nx = ty * rz - tz * ry;
    const ny = tz * rx - tx * rz;
    const facing = clamp(0.28 + Math.abs(ny) * 0.42 + Math.abs(rz) * 0.5, 0.22, 1);
    const half = widthAt(u, widthScale);
    const ridge = 0.55 + 0.45 * Math.abs(Math.sin(twist));

    for (let r = 0; r < rows; r += 1) {
      const v = r / (rows - 1) - 0.5;
      const camber = (0.25 - v * v) * 0.07;
      const px = here.x + rx * v * half * 2 + nx * camber;
      const py = here.y + ry * v * half * 2 + ny * camber;
      const pz = here.z + rz * v * half * 2;
      const persp = 1.08 / (0.78 + pz);
      const i = r * cols + c;
      xs[i] = (0.5 + (px - 0.5) * persp) * width;
      ys[i] = (0.52 + (py - 0.52) * persp) * height;
      const edge = 1 - Math.abs(v) * 0.35;
      shade[i] = facing * edge * (0.72 + ridge * 0.28);
    }
  }
}

function drawRibbon(ctx: CanvasRenderingContext2D, ribbon: Ribbon, alpha: number) {
  const { cols, rows, xs, ys, shade } = ribbon;

  ctx.beginPath();
  for (let c = 0; c < cols; c += 1) {
    const top = c;
    if (c === 0) ctx.moveTo(xs[top], ys[top]);
    else ctx.lineTo(xs[top], ys[top]);
  }
  for (let c = cols - 1; c >= 0; c -= 1) {
    const bottom = (rows - 1) * cols + c;
    ctx.lineTo(xs[bottom], ys[bottom]);
  }
  ctx.closePath();
  ctx.fillStyle = `rgba(8, 20, 38, ${0.5 * alpha})`;
  ctx.fill();

  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  ctx.beginPath();
  ctx.lineWidth = 0.85;
  ctx.strokeStyle = `rgba(164, 204, 230, ${0.38 * alpha})`;
  for (let c = 0; c < cols; c += 1) {
    for (let r = 0; r < rows; r += 1) {
      const i = r * cols + c;
      if (r === 0) ctx.moveTo(xs[i], ys[i]);
      else ctx.lineTo(xs[i], ys[i]);
    }
  }
  ctx.stroke();

  ctx.beginPath();
  ctx.lineWidth = 0.9;
  ctx.strokeStyle = `rgba(176, 214, 236, ${0.5 * alpha})`;
  for (let r = 1; r < rows - 1; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const i = r * cols + c;
      if (c === 0) ctx.moveTo(xs[i], ys[i]);
      else ctx.lineTo(xs[i], ys[i]);
    }
  }
  ctx.stroke();

  const ridgeRows = [0, 1, Math.floor(rows * 0.42), rows - 2, rows - 1];
  for (const r of ridgeRows) {
    ctx.beginPath();
    const bright = r <= 1 || r >= rows - 2;
    ctx.lineWidth = bright ? 1.7 : 1.15;
    ctx.strokeStyle = bright
      ? `rgba(226, 244, 255, ${0.88 * alpha})`
      : `rgba(186, 220, 240, ${0.62 * alpha})`;
    for (let c = 0; c < cols; c += 1) {
      const i = r * cols + c;
      if (c === 0) ctx.moveTo(xs[i], ys[i]);
      else ctx.lineTo(xs[i], ys[i]);
    }
    ctx.stroke();
  }

  ctx.beginPath();
  ctx.lineWidth = 3.2;
  ctx.strokeStyle = `rgba(168, 214, 240, ${0.16 * alpha})`;
  for (let c = 0; c < cols; c += 1) {
    const i = c;
    if (c === 0) ctx.moveTo(xs[i], ys[i]);
    else ctx.lineTo(xs[i], ys[i]);
  }
  ctx.stroke();

  ctx.beginPath();
  ctx.lineWidth = 1.05;
  ctx.strokeStyle = `rgba(210, 234, 248, ${0.28 * alpha})`;
  for (let r = 2; r < rows - 2; r += 3) {
    let drawing = false;
    for (let c = 0; c < cols; c += 1) {
      const i = r * cols + c;
      if (shade[i] < 0.62) {
        drawing = false;
        continue;
      }
      if (!drawing) ctx.moveTo(xs[i], ys[i]);
      else ctx.lineTo(xs[i], ys[i]);
      drawing = true;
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

    const back = makeRibbon(COLS, ROWS);
    const front = makeRibbon(COLS, ROWS);

    let frame = 0;
    let lastDraw = 0;
    let width = 0;
    let height = 0;
    let mouseX = 0.58;
    let mouseY = 0.5;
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
      energy = clamp(energy + Math.hypot(targetX - lastX, targetY - lastY) * 6, 0, 1.4);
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
      const time = reduce ? 0.8 : now * 0.001;
      buildRibbon(back, width, height, time, mouseX, mouseY, energy, 0.12, 0.78, 1.05);
      buildRibbon(front, width, height, time, mouseX, mouseY, energy, 0, 1, 0);
      drawRibbon(ctx, back, 0.62);
      drawRibbon(ctx, front, 1);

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
