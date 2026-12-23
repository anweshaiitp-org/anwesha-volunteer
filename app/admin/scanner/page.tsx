"use client";

import React, { useState, useCallback, useEffect, useRef } from "react";
import { Scanner, IDetectedBarcode } from "@yudiel/react-qr-scanner";
import { useAuth } from "@/context/AuthContext";
import {
  X,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Loader2,
  ChevronDown,
  User,
  Ticket,
  Building2,
  ShieldCheck,
  ShieldAlert,
  Clock,
  Scan,
  Activity,
  Fingerprint,
  MapPin,
  ArrowUpRight,
  ArrowDownLeft,
  WifiOff,
  RefreshCw,
  CalendarDays,
  BedDouble,
  UserRound,
  LogIn,
} from "lucide-react";

type GateType = "MAIN_GATE" | "FEST_ARENA";
type ActionType = "ENTRY" | "EXIT";
type FestDay = 1 | 2 | 3;
type PassTier = "ONE_DAY" | "TWO_DAY" | "THREE_DAY";
type EntitlementStatus = "ACTIVE" | "PAYMENT_DUE" | "CANCELLED" | "REVOKED";
type AccommodationVariant = "BASIC" | "PRO";
type ResultKind = "allow" | "deny" | "repeat" | "offline" | "error";
type FailureCause = "timeout" | "network" | "server" | "session" | "rejected";
type BadgeVariant = "emerald" | "rose" | "amber" | "violet" | "cyan" | "default" | "indigo" | "sage";

const GATE_REASONS = [
  "ALLOWED",
  "ALLOWED_EVENT_DAY",
  "ALLOWED_PAY_LATER",
  "EXIT",
  "FEST_NOT_LIVE",
  "NO_PASS",
  "PAYMENT_DUE",
  "PASS_CANCELLED",
  "PASS_REVOKED",
  "PASS_NOT_VALID_TODAY",
  "TICKET_REVOKED",
  "INVALID_TICKET",
  "MANUAL_ID_NOT_ALLOWED",
  "INVALID_QR",
  "ALREADY_INSIDE",
  "ALREADY_OUTSIDE",
  "QR_EXPIRED",
  "LIVE_QR_REQUIRED",
] as const;

type GateReason = (typeof GATE_REASONS)[number];

const isGateReason = (value: unknown): value is GateReason =>
  typeof value === "string" && (GATE_REASONS as readonly string[]).includes(value);

interface AccommodationSummary {
  variant: AccommodationVariant;
  label: string | null;
  status: EntitlementStatus | null;
}

interface PassSummary {
  tier: PassTier | null;
  label: string | null;
  valid_days: FestDay[];
  status: EntitlementStatus | null;
  source?: string | null;
  accommodation: AccommodationSummary | null;
}

interface ScanUser {
  name: string;
  anwesha_id: string;
  college?: string;
  id_card_type?: string | null;
  id_card_status?: string | null;
  has_accommodation?: boolean;
  gender?: string;
}

interface PassEvent {
  event_id: string;
  name: string;
  day: FestDay | null;
  team: string | null;
}

interface ScanResponse {
  success: boolean;
  status?: "SUCCESS" | "DENIED";
  gate_decision?: "ALLOW" | "DENY";
  reason?: string;
  message?: string;
  user?: ScanUser;
  pass?: PassSummary | null;
  events?: PassEvent[];
  pronite?: boolean;
  has_stay?: boolean;
  pay_later?: boolean;
  fest_day?: FestDay | null;
  valid_days?: FestDay[];
  gate_status?: "INSIDE" | "OUTSIDE";
  gate_id?: GateType;
  action?: ActionType;
  timestamp?: string;
}

interface ScanRequest {
  token: string;
  gate_id: GateType;
  action: ActionType;
}

type ScanAttempt =
  | { delivered: true; httpStatus: number; data: ScanResponse | null }
  | { delivered: false; cause: "timeout" | "network" };

interface ScanOutcome {
  id: number;
  kind: ResultKind;
  reason: GateReason | null;
  cause: FailureCause | null;
  httpStatus: number | null;
  data: ScanResponse | null;
  retried: boolean;
  gate: GateType;
  action: ActionType;
  at: string;
}

interface OutcomeCopy {
  headline: string;
  title: string;
  detail: string;
  note: string | null;
}

interface ScanLogEntry {
  id: number;
  time: string;
  name: string;
  kind: ResultKind;
  label: string;
  action: ActionType;
  gate: GateType;
}

const SCAN_ENDPOINT = "/api/gate/pass-scan";
const REQUEST_TIMEOUT_MS = 8000;
const RETRY_DELAY_MS = 700;
const COOLDOWN_MS = 3000;
const LOG_LIMIT = 30;
const FEST_DAYS: FestDay[] = [1, 2, 3];
const UNREACHABLE = "Couldn't reach server — scan again";
const RETRY_NOTE =
  "The connection dropped on the first try, so that attempt may already have been recorded. If you scanned this person only once, treat the scan as done.";

const REASON_COPY: Record<GateReason, { title: string; detail: string }> = {
  ALLOWED: { title: "Valid pass", detail: "Pass valid today — let them in" },
  ALLOWED_EVENT_DAY: { title: "Event participant", detail: "Registered for an event today — let them in" },
  ALLOWED_PAY_LATER: { title: "Valid pass · pay later", detail: "Contingent pay-later pass valid today — let them in" },
  EXIT: { title: "Exit recorded", detail: "Marked outside" },
  FEST_NOT_LIVE: { title: "Gates closed", detail: "Fest gates are not open right now" },
  NO_PASS: { title: "No fest pass", detail: "No pass on this account — send to registration desk" },
  PAYMENT_DUE: { title: "Pay later", detail: "Contingent pay-later pass — check the day before allowing" },
  PASS_CANCELLED: { title: "Pass cancelled", detail: "This pass was cancelled — send to registration desk" },
  PASS_REVOKED: { title: "Pass revoked", detail: "This pass has been revoked — no entry" },
  PASS_NOT_VALID_TODAY: { title: "Not valid today", detail: "Pass is not valid today" },
  TICKET_REVOKED: { title: "Ticket revoked", detail: "Ticket was revoked after exit — re-entry not allowed" },
  INVALID_TICKET: { title: "Invalid ticket", detail: "QR is invalid or was replaced by a newer ticket — ask for the latest ticket QR" },
  MANUAL_ID_NOT_ALLOWED: { title: "Scan the QR", detail: "Typing an Anwesha ID is admin-only — scan the ticket QR" },
  INVALID_QR: { title: "Invalid QR", detail: "Not a readable Anwesha ticket QR — ask for the ticket QR" },
  ALREADY_INSIDE: { title: "Already inside", detail: "This pass is already inside — do not let them in" },
  QR_EXPIRED: { title: "Old QR", detail: "Do not let them in on this code" },
  LIVE_QR_REQUIRED: { title: "Live QR needed", detail: "The emailed QR is not accepted — ask for the changing QR on the website" },
  ALREADY_OUTSIDE: { title: "Already outside", detail: "Not marked inside this gate — no exit recorded" },
};

const FAILURE_COPY: Record<FailureCause, { headline: string; title: string; detail: string }> = {
  timeout: { headline: "RETRY", title: UNREACHABLE, detail: `No response within ${REQUEST_TIMEOUT_MS / 1000} seconds` },
  network: { headline: "RETRY", title: UNREACHABLE, detail: "No connection — check mobile data or Wi-Fi" },
  server: { headline: "RETRY", title: UNREACHABLE, detail: "Server error — this is not an entry decision" },
  session: { headline: "SIGN IN", title: "Session expired — sign in again", detail: "Your volunteer login has expired" },
  rejected: { headline: "NOT SCANNED", title: "Scan not processed", detail: "The server did not accept this scan" },
};

const PASS_STATUS_LABEL: Record<EntitlementStatus, string> = {
  ACTIVE: "Active",
  PAYMENT_DUE: "Pay later",
  CANCELLED: "Cancelled",
  REVOKED: "Revoked",
};

const PASS_STATUS_VARIANT: Record<EntitlementStatus, BadgeVariant> = {
  ACTIVE: "emerald",
  PAYMENT_DUE: "amber",
  CANCELLED: "rose",
  REVOKED: "rose",
};

const ACCOMMODATION_LABEL: Record<AccommodationVariant, string> = {
  BASIC: "Basic Accommodation",
  PRO: "Pro Accommodation",
};

const toTitleCase = (value: string) =>
  value.charAt(0).toUpperCase() + value.slice(1).toLowerCase().replace(/_/g, " ");

const fmtTime = (iso?: string) =>
  (iso ? new Date(iso) : new Date()).toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    timeZone: "Asia/Kolkata",
  });

const gateLabel = (g: string) =>
  g === "MAIN_GATE" ? "Main Gate" : g === "FEST_ARENA" ? "Fest Arena" : g;

const dayList = (days: FestDay[]) =>
  days.length ? `Day ${[...days].sort((a, b) => a - b).join(", ")}` : "no fest day";

const validDaysOf = (data: ScanResponse | null): FestDay[] =>
  data?.valid_days?.length ? data.valid_days : data?.pass?.valid_days ?? [];

const reasonDetail = (reason: GateReason | null, data: ScanResponse | null): string => {
  const festDay = data?.fest_day ?? null;
  if (reason === "PASS_NOT_VALID_TODAY") {
    const valid = `pass valid on ${dayList(validDaysOf(data))}`;
    return festDay ? `Today is Day ${festDay} — ${valid}` : `Not valid today — ${valid}`;
  }
  if (reason === "ALLOWED" && festDay) return `Pass valid today (Day ${festDay}) — let them in`;
  if (reason === "ALLOWED_PAY_LATER" && festDay) return `Pay-later contingent pass valid today (Day ${festDay}) — let them in`;
  if (reason === "ALLOWED_EVENT_DAY" && festDay) return `Registered for an event on Day ${festDay} — let them in`;
  if (reason) return REASON_COPY[reason].detail;
  return data?.message ?? "";
};

const describeOutcome = (outcome: ScanOutcome): OutcomeCopy => {
  const { kind, cause, reason, data, httpStatus } = outcome;
  if (cause) {
    const copy = FAILURE_COPY[cause];
    const detail =
      cause === "rejected"
        ? data?.message || copy.detail
        : cause === "server" && httpStatus
        ? `${copy.detail} (HTTP ${httpStatus})`
        : copy.detail;
    return { headline: copy.headline, title: copy.title, detail, note: null };
  }
  const title = reason
    ? REASON_COPY[reason].title
    : kind === "allow"
    ? "Access granted"
    : kind === "repeat"
    ? "Already scanned"
    : "Access denied";
  return {
    headline: kind === "allow" ? "ALLOW" : kind === "repeat" ? title.toUpperCase() : "DENY",
    title,
    detail: reasonDetail(reason, data),
    note: kind === "repeat" && outcome.retried ? RETRY_NOTE : null,
  };
};

const classify = (httpStatus: number, data: ScanResponse | null): ResultKind => {
  if (!data || httpStatus >= 500) return "offline";
  if (data.success) return "allow";
  if (httpStatus === 409) return "repeat";
  if (data.gate_decision === "DENY" || typeof data.reason === "string") return "deny";
  return "error";
};

const buildOutcome = (attempt: ScanAttempt, retried: boolean, request: ScanRequest, id: number): ScanOutcome => {
  const base = { id, retried, gate: request.gate_id, action: request.action };
  if (!attempt.delivered) {
    return {
      ...base,
      kind: "offline",
      cause: attempt.cause,
      reason: null,
      httpStatus: null,
      data: null,
      at: new Date().toISOString(),
    };
  }
  const { httpStatus, data } = attempt;
  const kind = classify(httpStatus, data);
  const rawReason = data?.reason;
  const cause: FailureCause | null =
    kind === "offline" ? "server" : kind === "error" ? (httpStatus === 401 ? "session" : "rejected") : null;
  return {
    ...base,
    kind,
    cause,
    reason: isGateReason(rawReason) ? rawReason : null,
    httpStatus,
    data,
    at: data?.timestamp ?? new Date().toISOString(),
  };
};

const readResponse = async (res: Response): Promise<ScanResponse | null> => {
  const text = await res.text();
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null ? (parsed as ScanResponse) : null;
  } catch {
    return null;
  }
};

const postScan = async (request: ScanRequest): Promise<ScanAttempt> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(SCAN_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
      cache: "no-store",
      signal: controller.signal,
    });
    return { delivered: true, httpStatus: res.status, data: await readResponse(res) };
  } catch {
    return { delivered: false, cause: controller.signal.aborted ? "timeout" : "network" };
  } finally {
    clearTimeout(timer);
  }
};

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const submitScan = async (
  request: ScanRequest,
  onRetry: () => void
): Promise<{ attempt: ScanAttempt; retried: boolean }> => {
  const first = await postScan(request);
  if (first.delivered || first.cause === "timeout") return { attempt: first, retried: false };
  onRetry();
  await wait(RETRY_DELAY_MS);
  return { attempt: await postScan(request), retried: true };
};

const toLogEntry = (outcome: ScanOutcome): ScanLogEntry => ({
  id: outcome.id,
  time: fmtTime(outcome.at),
  name: outcome.data?.user?.name ?? (outcome.kind === "offline" ? "No response" : "Unknown"),
  kind: outcome.kind,
  label: describeOutcome(outcome).title,
  action: outcome.action,
  gate: outcome.gate,
});

type AudioWindow = Window & { webkitAudioContext?: typeof AudioContext };

function beep(freq: number, dur: number, type: OscillatorType = "sine", vol = 0.3) {
  try {
    const AudioCtor = window.AudioContext ?? (window as AudioWindow).webkitAudioContext;
    if (!AudioCtor) return;
    const ac = new AudioCtor();
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.type = type;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(vol, ac.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + dur);
    osc.start();
    osc.stop(ac.currentTime + dur);
    setTimeout(() => ac.close(), dur * 1000 + 200);
  } catch {}
}

const playSuccess = () => {
  beep(523, 0.12, "sine", 0.25);
  setTimeout(() => beep(880, 0.2, "sine", 0.2), 100);
};
const playDenied = () => {
  beep(200, 0.15, "sawtooth", 0.25);
  setTimeout(() => beep(160, 0.25, "sawtooth", 0.2), 120);
};
const playWarning = () => beep(440, 0.2, "triangle", 0.2);
const playRetry = () => {
  beep(330, 0.1, "triangle", 0.2);
  setTimeout(() => beep(330, 0.1, "triangle", 0.2), 180);
};

const FEEDBACK: Record<ResultKind, () => void> = {
  allow: playSuccess,
  deny: playDenied,
  repeat: playWarning,
  offline: playRetry,
  error: playRetry,
};

interface SheetTheme {
  sheetBg: string;
  headerBg: string;
  headerBorder: string;
  headerGlow: string;
  iconBg: string;
  icon: React.ReactNode;
  titleColor: string;
  accentLine: string;
}

const AMBER_SHEET = {
  sheetBg: "bg-gradient-to-b from-[#1a1508] via-[#0d0b04] to-[#0a0903]",
  headerBg: "bg-gradient-to-br from-amber-500/15 to-amber-600/5",
  headerBorder: "border-amber-500/20",
  headerGlow: "shadow-[inset_0_1px_0_rgba(245,158,11,0.15),0_0_40px_rgba(245,158,11,0.06)]",
  iconBg: "bg-amber-500/15 border-amber-500/30",
  titleColor: "text-amber-400",
  accentLine: "bg-gradient-to-r from-transparent via-amber-500/40 to-transparent",
};

const AMBER_ICON = "w-8 h-8 text-amber-400 drop-shadow-[0_0_8px_rgba(245,158,11,0.4)]";

const THEMES: Record<ResultKind, SheetTheme> = {
  allow: {
    sheetBg: "bg-gradient-to-b from-[#071a12] via-[#060d09] to-[#050a07]",
    headerBg: "bg-gradient-to-br from-emerald-500/15 to-emerald-600/5",
    headerBorder: "border-emerald-500/20",
    headerGlow: "shadow-[inset_0_1px_0_rgba(16,185,129,0.15),0_0_40px_rgba(16,185,129,0.06)]",
    iconBg: "bg-emerald-500/15 border-emerald-500/30",
    icon: <CheckCircle2 className="w-8 h-8 text-emerald-400 drop-shadow-[0_0_8px_rgba(16,185,129,0.4)]" />,
    titleColor: "text-emerald-400",
    accentLine: "bg-gradient-to-r from-transparent via-emerald-500/40 to-transparent",
  },
  deny: {
    sheetBg: "bg-gradient-to-b from-[#1a0808] via-[#0d0505] to-[#0a0404]",
    headerBg: "bg-gradient-to-br from-rose-500/15 to-rose-600/5",
    headerBorder: "border-rose-500/20",
    headerGlow: "shadow-[inset_0_1px_0_rgba(244,63,94,0.15),0_0_40px_rgba(244,63,94,0.06)]",
    iconBg: "bg-rose-500/15 border-rose-500/30",
    icon: <XCircle className="w-8 h-8 text-rose-400 drop-shadow-[0_0_8px_rgba(244,63,94,0.4)]" />,
    titleColor: "text-rose-400",
    accentLine: "bg-gradient-to-r from-transparent via-rose-500/40 to-transparent",
  },
  repeat: { ...AMBER_SHEET, icon: <AlertTriangle className={AMBER_ICON} /> },
  offline: { ...AMBER_SHEET, icon: <WifiOff className={AMBER_ICON} /> },
  error: { ...AMBER_SHEET, icon: <ShieldAlert className={AMBER_ICON} /> },
};

const LOG_STYLE: Record<ResultKind, { dot: string; text: string; bg: string }> = {
  allow: { dot: "bg-emerald-400 shadow-[0_0_6px_rgba(16,185,129,0.5)]", text: "text-emerald-400", bg: "bg-emerald-500/5" },
  deny: { dot: "bg-rose-400 shadow-[0_0_6px_rgba(244,63,94,0.5)]", text: "text-rose-400", bg: "bg-rose-500/5" },
  repeat: { dot: "bg-amber-400 shadow-[0_0_6px_rgba(245,158,11,0.5)]", text: "text-amber-400", bg: "bg-amber-500/5" },
  offline: { dot: "border-2 border-amber-400 bg-transparent", text: "text-amber-300", bg: "bg-amber-500/[0.03]" },
  error: { dot: "border-2 border-slate-400 bg-transparent", text: "text-slate-300", bg: "bg-white/[0.02]" },
};

function StatusBadge({
  children,
  variant = "default",
}: {
  children: React.ReactNode;
  variant?: BadgeVariant;
}) {
  const styles: Record<BadgeVariant, string> = {
    sage: "bg-[#86A995]/15 text-[#86A995] border-[#86A995]/30 shadow-[0_0_12px_rgba(134,169,149,0.15)]",
    emerald: "bg-emerald-500/10 text-emerald-400 border-emerald-500/25 shadow-[0_0_12px_rgba(16,185,129,0.1)]",
    rose: "bg-rose-500/10 text-rose-400 border-rose-500/25 shadow-[0_0_12px_rgba(244,63,94,0.1)]",
    amber: "bg-amber-500/10 text-amber-400 border-amber-500/25 shadow-[0_0_12px_rgba(245,158,11,0.1)]",
    violet: "bg-violet-500/10 text-violet-400 border-violet-500/25 shadow-[0_0_12px_rgba(139,92,246,0.1)]",
    cyan: "bg-cyan-500/10 text-cyan-400 border-cyan-500/25 shadow-[0_0_12px_rgba(6,182,212,0.1)]",
    indigo: "bg-indigo-500/10 text-indigo-400 border-indigo-500/25 shadow-[0_0_12px_rgba(99,102,241,0.1)]",
    default: "bg-slate-500/10 text-slate-400 border-slate-500/20",
  };
  return (
    <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold uppercase tracking-widest border backdrop-blur-sm ${styles[variant]}`}>
      {children}
    </span>
  );
}

function InfoRow({
  icon,
  label,
  value,
  mono = false,
  accent,
}: {
  icon: React.ReactNode;
  label: string;
  value: React.ReactNode;
  mono?: boolean;
  accent?: string;
}) {
  return (
    <div className="group flex items-start gap-3.5 py-3.5 border-b border-white/[0.04] last:border-0 transition-colors hover:bg-white/[0.015] px-1 -mx-1 rounded-lg">
      <div className={`mt-0.5 shrink-0 ${accent ? accent : "text-slate-500"}`}>{icon}</div>
      <div className="min-w-0 flex-1">
        <p className="text-[10px] uppercase tracking-[0.25em] text-slate-500 font-bold mb-1.5">
          {label}
        </p>
        <div
          className={`text-[14px] leading-relaxed break-words ${
            mono ? "font-mono tracking-[0.15em] text-white font-semibold" : "font-medium text-slate-200"
          }`}
        >
          {value}
        </div>
      </div>
    </div>
  );
}

function GateStatusIndicator({ status, kind }: { status?: string; kind: ResultKind }) {
  if (kind === "repeat") {
    return (
      <div className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-amber-500/8 border border-amber-500/20">
        <div className="w-2.5 h-2.5 rounded-full bg-amber-400 animate-pulse shadow-[0_0_8px_rgba(245,158,11,0.5)]" />
        <span className="text-[12px] font-bold text-amber-400 tracking-wide">ALREADY SCANNED</span>
      </div>
    );
  }
  if (status === "INSIDE") {
    return (
      <div className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-emerald-500/8 border border-emerald-500/20">
        <div className="w-2.5 h-2.5 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(16,185,129,0.5)]" />
        <span className="text-[12px] font-bold text-emerald-400 tracking-wide">INSIDE VENUE</span>
      </div>
    );
  }
  if (status === "OUTSIDE") {
    return (
      <div className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-cyan-500/8 border border-cyan-500/20">
        <div className="w-2.5 h-2.5 rounded-full bg-cyan-400 shadow-[0_0_8px_rgba(6,182,212,0.5)]" />
        <span className="text-[12px] font-bold text-cyan-400 tracking-wide">OUTSIDE VENUE</span>
      </div>
    );
  }
  return null;
}

function FestDayStrip({ today, validDays }: { today: FestDay | null; validDays: FestDay[] }) {
  return (
    <div className="grid grid-cols-3 gap-2">
      {FEST_DAYS.map((day) => {
        const valid = validDays.includes(day);
        const isToday = day === today;
        const tone = valid
          ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
          : "bg-white/[0.02] border-white/[0.06] text-slate-500";
        const ring = isToday ? (valid ? "ring-2 ring-emerald-400/80" : "ring-2 ring-rose-400/80") : "";
        return (
          <div key={day} className={`rounded-xl border px-2 py-2 text-center ${tone} ${ring}`}>
            <p className="text-[10px] font-bold uppercase tracking-[0.2em]">Day {day}</p>
            <p className="text-[12px] font-black mt-0.5">{valid ? "Valid" : "No"}</p>
            <p
              className={`text-[9px] font-bold uppercase tracking-[0.2em] mt-0.5 ${
                isToday ? (valid ? "text-emerald-300" : "text-rose-300") : "text-transparent"
              }`}
            >
              Today
            </p>
          </div>
        );
      })}
    </div>
  );
}

function PassPanel({ data, legacyBooked }: { data: ScanResponse | null; legacyBooked: boolean }) {
  const pass = data?.pass ?? null;
  const stay = pass?.accommodation ?? null;
  const festDay = data?.fest_day ?? null;
  const validDays = validDaysOf(data);
  const todayLine =
    festDay !== null ? `Today is Day ${festDay}` : data?.fest_day === null ? "Fest not live right now" : null;

  return (
    <section className="rounded-2xl bg-white/[0.025] border border-white/[0.06] p-4 mb-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <Ticket size={16} className="text-[#86A995] shrink-0" />
          <div className="min-w-0">
            <p className="text-[10px] uppercase tracking-[0.25em] text-slate-500 font-bold">Fest Pass</p>
            <p className="text-[16px] font-semibold text-white truncate">{pass?.label ?? "No fest pass"}</p>
          </div>
        </div>
        {pass?.status && (
          <StatusBadge variant={PASS_STATUS_VARIANT[pass.status] ?? "default"}>
            {PASS_STATUS_LABEL[pass.status] ?? pass.status}
          </StatusBadge>
        )}
      </div>

      <div className="mt-3">
        <FestDayStrip today={festDay} validDays={validDays} />
      </div>

      <p className="flex items-center gap-1.5 mt-2.5 text-[12px] text-slate-400">
        <CalendarDays size={13} className="text-slate-500 shrink-0" />
        <span>
          {todayLine && <span className="font-semibold text-slate-200">{todayLine}</span>}
          {todayLine && " · "}
          {validDays.length ? `Valid on ${dayList(validDays)}` : "No valid fest days"}
        </span>
      </p>

      <div className="flex items-center justify-between gap-3 mt-3 pt-3 border-t border-white/[0.05]">
        <div className="flex items-center gap-3 min-w-0">
          <BedDouble size={16} className="text-emerald-400/80 shrink-0" />
          <div className="min-w-0">
            <p className="text-[10px] uppercase tracking-[0.25em] text-slate-500 font-bold">Accommodation</p>
            <p className="text-[14px] font-medium text-slate-200 truncate">
              {stay ? stay.label ?? ACCOMMODATION_LABEL[stay.variant] ?? stay.variant : legacyBooked ? "Booked" : "Not booked"}
            </p>
            {stay?.status && stay.status !== "ACTIVE" && (
              <div className="mt-1">
                <StatusBadge variant={PASS_STATUS_VARIANT[stay.status] ?? "default"}>
                  {PASS_STATUS_LABEL[stay.status] ?? stay.status}
                </StatusBadge>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

/** The volunteer compares this name and college with the ID card in the person's hand. */
function IdentityCard({ user }: { user: ScanUser }) {
  const verified = user.id_card_status === "VERIFIED";
  return (
    <div className="rounded-2xl bg-white/[0.025] border border-white/[0.06] overflow-hidden px-4 mb-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]">
      <p className="pt-3 text-[13px] font-semibold text-amber-200">Match this name with their ID card</p>
      <InfoRow icon={<Building2 size={15} />} label="College" value={user.college || "Not provided"} accent="text-[#86A995]/80" />
      <InfoRow
        icon={<Fingerprint size={15} />}
        label="ID check"
        value={verified ? "Approved by the team" : "Not approved yet — send to the help desk"}
        accent={verified ? "text-[#86A995]" : "text-amber-400"}
      />
      {user.gender && (
        <InfoRow icon={<UserRound size={15} />} label="Gender" value={toTitleCase(user.gender)} accent="text-[#86A995]/80" />
      )}
    </div>
  );
}

function YesNo({ label, yes }: { label: string; yes: boolean }) {
  return (
    <div className={`rounded-xl border px-3 py-2 ${yes ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300" : "bg-white/[0.02] border-white/[0.06] text-slate-400"}`}>
      <p className="text-[11px] font-semibold">{label}</p>
      <p className="text-[14px] font-black">{yes ? "Yes" : "No"}</p>
    </div>
  );
}

function EventsPanel({ data }: { data: ScanResponse }) {
  const events = data.events ?? [];
  return (
    <section className="rounded-2xl bg-white/[0.025] border border-white/[0.06] p-4 mb-4">
      <div className="grid grid-cols-2 gap-2">
        <YesNo label="Pronite" yes={Boolean(data.pronite)} />
        <YesNo label="Stay" yes={Boolean(data.has_stay)} />
      </div>
      <p className="mt-4 text-[12px] font-semibold text-slate-400">{events.length ? `Events (${events.length})` : "No events"}</p>
      <ul className="mt-1 divide-y divide-white/[0.05]">
        {events.map((event) => (
          <li key={`${event.event_id}-${event.team ?? ""}`} className="flex items-baseline justify-between gap-3 py-2">
            <span className="min-w-0 text-[14px] text-slate-100 break-words">
              {event.name}
              {event.team && <span className="text-slate-400"> · {event.team}</span>}
            </span>
            <span className="shrink-0 text-[12px] text-slate-400">{event.day ? `Day ${event.day}` : "Other day"}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ResultSheet({
  outcome,
  onClose,
  onSignIn,
}: {
  outcome: ScanOutcome;
  onClose: () => void;
  onSignIn: () => void;
}) {
  const t = THEMES[outcome.kind];
  const copy = describeOutcome(outcome);
  const data = outcome.data;
  const user = data?.user;
  const failed = outcome.kind === "offline" || outcome.kind === "error";
  const showsServerMessage = outcome.cause === null || outcome.cause === "server";
  const serverMessage =
    showsServerMessage && data?.message && data.message !== copy.detail ? data.message : null;
  const hasPassInfo = data?.pass !== undefined || data?.fest_day !== undefined;

  return (
    <div
      className="absolute inset-0 z-30 flex flex-col justify-end bg-black/70 backdrop-blur-md"
      onClick={onClose}
      style={{ animation: "fadeIn 0.2s ease-out" }}
    >
      <div
        className={`relative flex flex-col w-full max-w-lg mx-auto rounded-t-[2rem] overflow-hidden
          ${t.sheetBg} border-t border-x border-white/[0.08] text-white`}
        onClick={(e) => e.stopPropagation()}
        style={{ maxHeight: "88vh", animation: "slideUp 0.35s cubic-bezier(0.16,1,0.3,1)" }}
      >
        <div className="flex justify-center pt-3 pb-1 shrink-0">
          <div className="w-10 h-1 rounded-full bg-white/15" />
        </div>

        <button
          onClick={onClose}
          aria-label="Close"
          className="absolute top-4 right-4 p-2.5 rounded-xl bg-white/10 hover:bg-white/20 transition-all duration-200 backdrop-blur-md border border-white/20 hover:border-white/30 hover:scale-105 active:scale-95 z-50"
          id="gate-sheet-close-btn"
        >
          <X size={20} className="text-white" />
        </button>

        <div className={`relative shrink-0 px-5 sm:px-6 pt-4 pb-5 ${t.headerBg} border-b ${t.headerBorder} ${t.headerGlow}`}>
          <div className="flex items-center gap-3.5 pr-12">
            <div className={`shrink-0 p-2.5 rounded-2xl border ${t.iconBg} backdrop-blur-sm`}>{t.icon}</div>
            <div className="min-w-0">
              <p
                className={`${
                  copy.headline.length > 6 ? "text-3xl" : "text-5xl"
                } font-black tracking-tight leading-[0.95] break-words ${t.titleColor}`}
              >
                {copy.headline}
              </p>
              <p className="text-[15px] font-bold text-white mt-1.5 leading-snug">{copy.title}</p>
            </div>
          </div>
          {copy.detail && copy.detail !== copy.title && (
            <p className="text-[15px] text-slate-100 font-semibold mt-3 leading-snug">{copy.detail}</p>
          )}
          {serverMessage && (
            <p className="text-[12px] text-slate-500 mt-1.5 leading-snug break-words">{serverMessage}</p>
          )}
          {copy.note && (
            <p className="mt-3 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-200 leading-snug">
              {copy.note}
            </p>
          )}
          <div className={`absolute bottom-0 left-6 right-6 h-px ${t.accentLine}`} />
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-5 sm:px-6 py-5">
          {user && (
            <div className="flex items-center gap-4 mb-4">
              <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-white/10 to-white/[0.02] flex items-center justify-center shrink-0 border border-white/10 shadow-inner">
                <User size={24} className="text-white/50" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-xl font-semibold text-white leading-tight tracking-tight break-words">
                  {user.name}
                </p>
                <div className="flex flex-wrap gap-2 mt-2">
                  <StatusBadge variant="sage">{user.anwesha_id}</StatusBadge>
                  {data?.pay_later && <StatusBadge variant="amber">Pay later</StatusBadge>}
                  <GateStatusIndicator status={data?.gate_status} kind={outcome.kind} />
                </div>
              </div>
            </div>
          )}

          {hasPassInfo && <PassPanel data={data} legacyBooked={Boolean(user?.has_accommodation)} />}

          {user && <IdentityCard user={user} />}

          {data?.events && <EventsPanel data={data} />}

          {!user && !hasPassInfo && (
            <div className="py-6 text-center">
              <div className="w-16 h-16 rounded-2xl bg-white/[0.03] border border-white/[0.06] flex items-center justify-center mx-auto mb-4">
                {failed ? <WifiOff size={28} className="text-slate-600" /> : <XCircle size={28} className="text-slate-600" />}
              </div>
              <p className="text-slate-400 text-sm">
                {failed ? "Ask them to hold the QR steady and scan again." : "No attendee details for this QR."}
              </p>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 mt-3 mb-1 text-[11px] text-slate-600 font-mono">
            <Clock size={11} />
            <span>{fmtTime(outcome.at)}</span>
            <span className="text-slate-700">•</span>
            <MapPin size={11} />
            <span>{gateLabel(outcome.gate)}</span>
            <span className="text-slate-700">•</span>
            <span>{outcome.action}</span>
            {outcome.retried && (
              <>
                <span className="text-slate-700">•</span>
                <span>retried</span>
              </>
            )}
          </div>
        </div>

        <div className="shrink-0 px-5 sm:px-6 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] border-t border-white/[0.06] bg-black/30">
          {outcome.cause === "session" ? (
            <button
              onClick={onSignIn}
              id="gate-sheet-signin-btn"
              className="flex items-center justify-center gap-2 w-full py-3.5 rounded-2xl bg-amber-400 text-[#140f02] text-[15px] font-black tracking-wide active:scale-[0.98] transition-transform"
            >
              <LogIn size={18} className="stroke-[2.5]" />
              Sign in again
            </button>
          ) : (
            <button
              onClick={onClose}
              id="gate-sheet-next-btn"
              className={`flex items-center justify-center gap-2 w-full py-3.5 rounded-2xl text-[15px] font-black tracking-wide active:scale-[0.98] transition-transform ${
                failed
                  ? "bg-amber-400 text-[#140f02]"
                  : "bg-[#86A995] text-[#050f09] shadow-[0_0_15px_rgba(134,169,149,0.3)]"
              }`}
            >
              {failed ? <RefreshCw size={18} className="stroke-[2.5]" /> : <Scan size={18} className="stroke-[2.5]" />}
              {failed ? "Scan again" : "Scan next"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function LogRow({ e }: { e: ScanLogEntry }) {
  const s = LOG_STYLE[e.kind];
  return (
    <div className={`flex items-center gap-3 py-2.5 border-b border-white/[0.03] last:border-0 text-[12px] ${s.bg} px-2 -mx-2 rounded-lg`}>
      <span className={`w-2 h-2 rounded-full shrink-0 ${s.dot}`} />
      <span className="text-slate-500 font-mono w-16 shrink-0 text-[11px]">{e.time}</span>
      <span className="flex-1 min-w-0">
        <span className={`block font-semibold truncate ${s.text}`}>{e.name}</span>
        <span className="block text-[10px] text-slate-500 truncate">{e.label}</span>
      </span>
      <span className="text-slate-600 shrink-0 hidden sm:block text-[11px]">{gateLabel(e.gate)}</span>
      <span
        className={`shrink-0 font-bold px-2 py-0.5 rounded-md text-[10px] border ${
          e.action === "ENTRY"
            ? "bg-indigo-500/10 text-indigo-400 border-indigo-500/20"
            : "bg-amber-500/10 text-amber-400 border-amber-500/20"
        }`}
      >
        {e.action}
      </span>
    </div>
  );
}

export default function GateScannerPage() {
  const { logout } = useAuth();
  const [gate, setGate] = useState<GateType>("MAIN_GATE");
  const [action, setAction] = useState<ActionType>("ENTRY");
  const [isLoading, setIsLoading] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [outcome, setOutcome] = useState<ScanOutcome | null>(null);
  const [log, setLog] = useState<ScanLogEntry[]>([]);
  const [showLog, setShowLog] = useState(false);
  const [cooldown, setCooldown] = useState(false);
  const [lastToken, setLastToken] = useState<string | null>(null);
  const [scanCount, setScanCount] = useState(0);
  const busyRef = useRef(false);
  const sequenceRef = useRef(0);

  useEffect(() => {
    if (!cooldown) return;
    const timer = setTimeout(() => {
      setCooldown(false);
      setLastToken(null);
    }, COOLDOWN_MS);
    return () => clearTimeout(timer);
  }, [cooldown]);

  const closeSheet = useCallback(() => {
    setOutcome(null);
    setLastToken(null);
  }, []);

  const handleScan = useCallback(
    async (token: string) => {
      if (busyRef.current || cooldown || !token || lastToken === token) return;
      busyRef.current = true;
      setLastToken(token);
      setIsLoading(true);
      setRetrying(false);
      setOutcome(null);

      try {
        const request: ScanRequest = { token, gate_id: gate, action };
        const { attempt, retried } = await submitScan(request, () => setRetrying(true));
        sequenceRef.current += 1;
        const next = buildOutcome(attempt, retried, request, sequenceRef.current);

        setOutcome(next);
        if (next.kind !== "offline") setScanCount((c) => c + 1);
        FEEDBACK[next.kind]();
        setLog((prev) => [toLogEntry(next), ...prev].slice(0, LOG_LIMIT));
      } finally {
        busyRef.current = false;
        setIsLoading(false);
        setRetrying(false);
        setCooldown(true);
      }
    },
    [gate, action, cooldown, lastToken]
  );

  const isEntry = action === "ENTRY";

  return (
    <div className="relative flex flex-col bg-[#050608] text-white overflow-hidden h-full w-full min-h-0">
      <style>{`
        @keyframes scanLine {
          0%   { top: 4px;            opacity: 0; }
          5%   { opacity: 1; }
          95%  { opacity: 1; }
          100% { top: calc(100% - 4px); opacity: 0; }
        }
        @keyframes slideUp {
          from { transform: translateY(100%); }
          to   { transform: translateY(0); }
        }
        @keyframes fadeIn {
          from { opacity: 0; }
          to   { opacity: 1; }
        }
        @keyframes pulseGlow {
          0%, 100% { opacity: 0.4; }
          50%      { opacity: 1; }
        }
        @keyframes cornerPulse {
          0%, 100% { opacity: 0.7; }
          50%      { opacity: 1; filter: drop-shadow(0 0 6px currentColor); }
        }
        @keyframes breathe {
          0%, 100% { transform: scale(1); }
          50%      { transform: scale(1.02); }
        }
      `}</style>

      <div className="relative z-10 shrink-0">
        <div className="h-[2px] bg-gradient-to-r from-transparent via-[#86A995]/60 to-transparent" />

        <div className="flex items-center gap-1.5 sm:gap-2.5 px-2.5 sm:px-3 py-2 sm:py-3 bg-[#0c0e12] border-b border-white/[0.08]">
          <div className="relative flex-1 min-w-0">
            <select
              id="gate-select"
              value={gate}
              onChange={(e) => setGate(e.target.value as GateType)}
              className="w-full bg-[#13161c] border border-neutral-800 text-white font-bold rounded-xl
                px-2.5 sm:px-4 py-2 sm:py-2.5 text-xs sm:text-[13px] outline-none appearance-none
                focus:ring-2 focus:ring-[#86A995]/20 focus:border-[#86A995] cursor-pointer
                transition-all duration-200 hover:border-neutral-700 truncate pr-7 sm:pr-8"
            >
              <option value="MAIN_GATE" className="bg-[#111]">🚪 Main Gate</option>
              <option value="FEST_ARENA" className="bg-[#111]">🎪 Fest Arena</option>
            </select>
            <ChevronDown size={14} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-neutral-500 pointer-events-none shrink-0" />
          </div>

          <div className="flex bg-[#13161c] border border-neutral-800 rounded-xl p-0.5 sm:p-1 shrink-0">
            <button
              id="mode-entry-btn"
              onClick={() => setAction("ENTRY")}
              className={`flex items-center gap-1 sm:gap-1.5 px-2 sm:px-3.5 py-1.5 sm:py-2 rounded-lg text-[11px] sm:text-xs font-black tracking-wider
                transition-all duration-200 ${
                  isEntry
                    ? "bg-[#86A995] text-[#050f09] shadow-[0_0_15px_rgba(134,169,149,0.3)]"
                    : "text-neutral-400 hover:text-white"
                }`}
            >
              <ArrowDownLeft size={12} className="stroke-[2.5]" />
              ENTRY
            </button>
            <button
              id="mode-exit-btn"
              onClick={() => setAction("EXIT")}
              className={`flex items-center gap-1 sm:gap-1.5 px-2 sm:px-3.5 py-1.5 sm:py-2 rounded-lg text-[11px] sm:text-xs font-black tracking-wider
                transition-all duration-200 ${
                  !isEntry
                    ? "bg-[#86A995] text-[#050f09] shadow-[0_0_15px_rgba(134,169,149,0.3)]"
                    : "text-neutral-400 hover:text-white"
                }`}
            >
              <ArrowUpRight size={12} className="stroke-[2.5]" />
              EXIT
            </button>
          </div>

          <button
            id="log-toggle-btn"
            onClick={() => setShowLog((v) => !v)}
            className={`shrink-0 p-2 sm:p-2.5 rounded-xl border transition-all duration-200 ${
              showLog
                ? "bg-[#86A995]/15 border-[#86A995]/30 text-[#86A995] shadow-[0_0_12px_rgba(134,169,149,0.15)]"
                : "bg-[#13161c] border-neutral-800 text-neutral-400 hover:text-white hover:border-neutral-700"
            }`}
            title="Scan log"
          >
            <Activity size={15} />
          </button>
        </div>
      </div>

      <div className="relative flex-1 overflow-hidden bg-black">
        <Scanner
          paused={outcome !== null || isLoading || cooldown}
          allowMultiple={true}
          onScan={(codes: IDetectedBarcode[]) => {
            if (codes.length > 0) handleScan(codes[0].rawValue);
          }}
          onError={(e) => console.error(e?.message)}
          scanDelay={350}
          styles={{
            container: { width: "100%", height: "100%" },
            video: { objectFit: "cover" },
          }}
        />

        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            background: "radial-gradient(ellipse at center, transparent 30%, rgba(0,0,0,0.6) 100%)",
          }}
        />

        <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
          <div className="relative w-60 h-60" style={{ animation: cooldown ? "none" : "breathe 3s ease-in-out infinite" }}>
            {[
              { pos: "top-0 left-0", round: "rounded-tl-3xl", border: "border-t-[3px] border-l-[3px]" },
              { pos: "top-0 right-0", round: "rounded-tr-3xl", border: "border-t-[3px] border-r-[3px]" },
              { pos: "bottom-0 left-0", round: "rounded-bl-3xl", border: "border-b-[3px] border-l-[3px]" },
              { pos: "bottom-0 right-0", round: "rounded-br-3xl", border: "border-b-[3px] border-r-[3px]" },
            ].map((c, i) => (
              <div
                key={i}
                className={`absolute w-10 h-10 ${c.pos} ${c.round} ${c.border} ${
                  cooldown ? "border-slate-600/40" : "border-[#86A995]"
                } transition-colors duration-500`}
                style={{
                  animation: cooldown ? "none" : `cornerPulse 2s ease-in-out ${i * 0.15}s infinite`,
                }}
              />
            ))}

            {!cooldown && !isLoading && (
              <div
                className="absolute left-2 right-2 h-[2px] rounded-full bg-[#86A995] shadow-[0_0_15px_#86A995]"
                style={{
                  animation: "scanLine 2.2s ease-in-out infinite",
                  top: "0",
                }}
              />
            )}

            <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2">
              <div className={`w-2 h-2 rounded-full ${cooldown ? "bg-slate-500/30" : "bg-[#86A995]/60"}`} />
            </div>
          </div>
        </div>

        <div className="absolute bottom-5 left-0 right-0 flex justify-center pointer-events-none">
          {isLoading ? (
            <div className="flex items-center gap-2.5 bg-black/85 backdrop-blur-xl px-5 py-2.5 rounded-full border border-[#86A995]/30 shadow-[0_0_20px_rgba(134,169,149,0.15)]">
              <Loader2 size={14} className="animate-spin text-[#86A995]" />
              <span className="text-[12px] font-bold text-[#86A995] tracking-wide">
                {retrying ? "RETRYING" : "VERIFYING"}
              </span>
            </div>
          ) : cooldown ? (
            <div className="flex items-center gap-2.5 bg-black/85 backdrop-blur-xl px-5 py-2.5 rounded-full border border-white/[0.08]">
              <div className="w-2 h-2 rounded-full bg-slate-500 animate-pulse" />
              <span className="text-[12px] font-semibold text-slate-500 tracking-wide">COOLDOWN</span>
            </div>
          ) : (
            <div className="flex items-center gap-2.5 bg-black/85 backdrop-blur-xl px-5 py-2.5 rounded-full border border-white/[0.08] shadow-lg">
              <Scan size={14} className="text-[#86A995]" style={{ animation: "pulseGlow 2s ease-in-out infinite" }} />
              <span className="text-[12px] font-bold text-white/80 tracking-wide">{gateLabel(gate)}</span>
              <span className="text-slate-600">•</span>
              <span className="text-[12px] font-black tracking-wider text-[#86A995]">{action}</span>
              {scanCount > 0 && (
                <>
                  <span className="text-slate-600">•</span>
                  <span className="text-[11px] font-mono text-slate-400 font-bold">{scanCount}</span>
                </>
              )}
            </div>
          )}
        </div>

        {isLoading && (
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-10">
            <div className="flex flex-col items-center gap-4">
              <div
                className={`w-20 h-20 rounded-3xl border flex items-center justify-center ${
                  isEntry
                    ? "bg-indigo-500/10 border-indigo-500/20 shadow-[0_0_30px_rgba(99,102,241,0.15)]"
                    : "bg-amber-500/10 border-amber-500/20 shadow-[0_0_30px_rgba(245,158,11,0.15)]"
                }`}
              >
                <Loader2 size={32} className={`animate-spin ${isEntry ? "text-indigo-400" : "text-amber-400"}`} />
              </div>
              <div className="text-center">
                <p className="text-sm font-bold text-white/80 tracking-wide">
                  {retrying ? "Connection dropped — retrying" : "Verifying Pass"}
                </p>
                <p className="text-[11px] text-slate-500 mt-1 font-mono">{gateLabel(gate)}</p>
              </div>
            </div>
          </div>
        )}

        {outcome && (
          <ResultSheet key={outcome.id} outcome={outcome} onClose={closeSheet} onSignIn={logout} />
        )}
      </div>

      <div
        className={`shrink-0 overflow-hidden transition-all duration-400 ease-out bg-[#06080c] border-t border-white/[0.04] ${
          showLog ? "max-h-72" : "max-h-0"
        }`}
      >
        <div className="flex items-center justify-between px-4 pt-3 pb-2">
          <div className="flex items-center gap-2.5">
            <Activity size={13} className="text-indigo-400/60" />
            <span className="text-[11px] font-bold text-slate-500 uppercase tracking-[0.2em]">Scan Log</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-slate-600 font-mono">{log.length} scans</span>
            {log.length > 0 && (
              <button
                onClick={() => setLog([])}
                className="text-[10px] text-slate-600 hover:text-rose-400 transition-colors font-bold uppercase tracking-wider"
              >
                Clear
              </button>
            )}
          </div>
        </div>
        <div className="overflow-y-auto max-h-56 px-4 pb-3">
          {log.length === 0 ? (
            <div className="py-8 text-center">
              <ShieldCheck size={24} className="text-slate-700 mx-auto mb-2" />
              <p className="text-slate-700 text-xs font-medium">No scans yet — start scanning!</p>
            </div>
          ) : (
            log.map((e) => <LogRow key={e.id} e={e} />)
          )}
        </div>
      </div>
    </div>
  );
}
