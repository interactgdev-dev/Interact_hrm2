"use client";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import {
  FaIdCard,
  FaLock,
} from "react-icons/fa";
import { persistSavedLogin } from "@/lib/saved-login-client";
import {
  markAdminPortal,
  markEmployeePortal,
} from "@/lib/access-control/employee-shell";
import {
  employeeDisplayNameFromRecord,
  sanitizeEmployeeDisplayName,
} from "@/lib/employee-login-lookup";
import styles from "./login.module.css";
import { AuthLoginCarousel } from "./AuthLoginCarousel";

function AuthCursorGlow() {
  const glowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const glow = glowRef.current;
    if (!glow) return;

    const onMove = (event: PointerEvent) => {
      glow.style.transform = `translate3d(${event.clientX}px, ${event.clientY}px, 0)`;
      glow.style.opacity = "1";
    };
    const onLeave = () => {
      glow.style.opacity = "0";
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.addEventListener("mouseleave", onLeave);
    return () => {
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("mouseleave", onLeave);
    };
  }, []);

  return <div ref={glowRef} className={styles.cursorGlow} aria-hidden />;
}

type CarouselSlideDto = { id: number; url: string };
type CarouselSettingsDto = {
  enabled: boolean;
  intervalMs: number;
  animation: "fade" | "fade-zoom" | "slide";
  includeBrandSlide: boolean;
};

export default function LoginPage() {
  const router = useRouter();
  const [loginId, setLoginId] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [carouselImages, setCarouselImages] = useState<CarouselSlideDto[]>([]);
  const [carouselSettings, setCarouselSettings] = useState<CarouselSettingsDto>({
    enabled: true,
    intervalMs: 5000,
    animation: "fade",
    includeBrandSlide: true,
  });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/login-carousel", { cache: "no-store" });
        const data = await res.json();
        if (cancelled || !data.success) return;
        if (data.settings) {
          setCarouselSettings({
            enabled: data.settings.enabled !== false,
            intervalMs: Number(data.settings.intervalMs) || 5000,
            animation: data.settings.animation || "fade",
            includeBrandSlide: data.settings.includeBrandSlide !== false,
          });
        }
        if (Array.isArray(data.slides)) {
          setCarouselImages(
            data.slides.map((s: { id: number; url: string }) => ({
              id: s.id,
              url: s.url,
            })),
          );
        }
      } catch {
        /* keep brand-only fallback */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const persistCredentials = useCallback(
    async (id: string, pass: string) => {
      if (!rememberMe) return;
      await persistSavedLogin(id, pass);
    },
    [rememberMe],
  );

  const performLogin = useCallback(
    async (rawLoginId: string, rawPassword: string) => {
      setError("");
      setLoading(true);
      const trimmedLoginId = rawLoginId.trim();
      const id = trimmedLoginId.toLowerCase();
      const isAdminId =
        id === "admin@interact.com" || id === "interactadmin" || id === "admin";

      if (isAdminId) {
        const adminRes = await fetch("/api/admin-login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ loginId: trimmedLoginId, password: rawPassword }),
        });
        const adminData = await adminRes.json();
        if (adminData.success) {
          if (typeof window !== "undefined") {
            localStorage.setItem("loginId", trimmedLoginId);
            markAdminPortal();
            try {
              window.dispatchEvent(new Event("hrm-auth-changed"));
            } catch {
              /* ignore */
            }
          }
          await persistCredentials(trimmedLoginId, rawPassword);
          router.push("/dashboard");
          setLoading(false);
          return;
        }
        setError(adminData.error || "Invalid admin credentials.");
        setLoading(false);
        return;
      }

      try {
        const res = await fetch("/api/employee-login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ loginId: trimmedLoginId, password: rawPassword }),
        });
        const data = await res.json();
        if (data.success) {
          if (typeof window !== "undefined") {
            localStorage.setItem("loginId", trimmedLoginId);
            localStorage.setItem("userRole", data.role || data.employee?.role || "Officer");
            const empId = String(data.employee?.id ?? data.employee?.employee_id ?? "").trim();
            const empName = sanitizeEmployeeDisplayName(
              data.display_name || employeeDisplayNameFromRecord(data.employee),
              "Employee",
            );
            markEmployeePortal(empId || undefined, empName);
            localStorage.setItem("employeeName", empName);
            if (empId && /^\d+$/.test(empId)) {
              localStorage.setItem("employeeId", empId);
            } else {
              localStorage.removeItem("employeeId");
            }
            try {
              window.dispatchEvent(new Event("hrm-auth-changed"));
            } catch {
              /* ignore */
            }
          }
          await persistCredentials(trimmedLoginId, rawPassword);
          router.push("/employee-dashboard");
        } else {
          setError(data.error || "Invalid credentials. Please try again.");
        }
      } catch {
        setError("Login failed. Please try again.");
      }
      setLoading(false);
    },
    [persistCredentials, router],
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await performLogin(loginId, password);
  };

  return (
    <div className={styles.authStage}>
      <AuthCursorGlow />
      <AuthLoginCarousel
        images={carouselImages}
        includeBrandSlide={carouselSettings.includeBrandSlide}
        enabled={carouselSettings.enabled}
        intervalMs={carouselSettings.intervalMs}
        animation={carouselSettings.animation}
        brand={null}
      />

      <section className={styles.heroPane}>
        <h2>
          Empowering global BPO operations
          <br />
          in a connected workspace.
        </h2>
        <p>
          The unified internal workforce platform for
          <br />
          Interact Global.
        </p>
      </section>

      <section className={styles.loginPane}>
        <div className={styles.loginCard}>
          <div className={styles.cardBrand}>
            <Image
              src="/interact-globe-logo.png"
              alt=""
              width={40}
              height={40}
              className={styles.cardBrandImg}
              priority
            />
            <span className={styles.cardBrandText}>
              <strong>Interact Global</strong>
            </span>
          </div>

          <span className={styles.accessBadge}>
            <FaLock aria-hidden />
            INTERNAL ACCESS ONLY
          </span>
          <h1 className={styles.formTitle}>Sign In</h1>

          <form className={styles.form} onSubmit={handleSubmit} method="post" autoComplete="on">
            <label className={styles.fieldLabel} htmlFor="hrm-login-id">
              Work Email or Employee ID
            </label>
            <div className={styles.inputWrap}>
              <span className={styles.inputIconLeft} aria-hidden>
                <FaIdCard />
              </span>
              <input
                id="hrm-login-id"
                type="text"
                name="username"
                autoComplete="username"
                placeholder="e.g., name@interactglobal.com or IG-XXXXX"
                className={`${styles.input} ${styles.inputWithLeftIcon}`}
                value={loginId}
                onChange={(e) => setLoginId(e.target.value)}
                required
              />
            </div>

            <label className={styles.fieldLabel} htmlFor="hrm-login-password">
              Password
            </label>
            <div className={styles.passwordWrapper}>
              <span className={styles.inputIconLeft} aria-hidden>
                <FaLock />
              </span>
              <input
                id="hrm-login-password"
                type={showPassword ? "text" : "password"}
                name="password"
                autoComplete="current-password"
                placeholder="Enter your password"
                className={`${styles.input} ${styles.inputWithLeftIcon} ${styles.inputWithShow}`}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
              <button
                type="button"
                className={styles.togglePasswordBtn}
                onClick={() => setShowPassword(!showPassword)}
              >
                {showPassword ? "Hide" : "Show"}
              </button>
            </div>

            <div className={styles.rowBetween}>
              <label className={styles.remember}>
                <input
                  type="checkbox"
                  checked={rememberMe}
                  onChange={(e) => setRememberMe(e.target.checked)}
                />
                Remember me
              </label>
              <a
                className={styles.linkBtn}
                onClick={() => router.push("/auth/forgot-password")}
              >
                Forgot Password?
              </a>
            </div>

            <button type="submit" className={styles.button} disabled={loading}>
              {loading ? "SIGNING IN..." : "SIGN IN"}
            </button>
          </form>

          {error && <div className={styles.error}>{error}</div>}
        </div>
      </section>
    </div>
  );
}
