'use client';

/**
 * AdminDashboard — rebuilt around real server-side data
 *
 * Architecture:
 *   - Auth:      Server-side session via /api/admin/auth/login (no JS-visible password hash)
 *   - Data:      All metrics from /api/admin/* (SQLite local dev, Postgres production)
 *   - Fallback:  localStorage analytics shown in a separate "Local Diagnostics" tab
 *                so historical browser data is still accessible but clearly labelled
 *   - GA4:       Link out + clear label — we never pretend internal ≈ GA4
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import {
  Lock, BarChart3, Users, FileDown, Mail, Github, Zap, TrendingUp,
  RefreshCw, AlertTriangle, Shield, Clock, Monitor, Globe, Activity,
  ExternalLink, ArrowRight, CheckCircle, XCircle, AlertCircle,
  Server, Database, Wifi, WifiOff, ChevronDown, ChevronUp, Search,
} from 'lucide-react';
import { GA4_MEASUREMENT_ID } from '@/config/analytics';
import { PwaInstallPrompt } from '@/components/admin/PwaInstallPrompt';
import {
  adminApi,
  type AdminOverview,
  type AdminTrend,
  type AdminEvent,
  type AdminUser,
  type AdminHealth,
} from '@/services/analyticsService';
// localStorage fallback (kept for local diagnostics tab only)
import {
  DailyMetrics, loadStore, loadActivity, ActivityEntry,
} from '@/lib/analytics/localCollector';

// ─── Types ────────────────────────────────────────────────────────────────────

type DateRange = 'today' | '7d' | '30d' | 'all';
type Tab = 'overview' | 'users' | 'events' | 'health' | 'local';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function pct(n: number, d: number) { return d === 0 ? 0 : Math.round((n / d) * 100); }

function pctColor(v: number) {
  if (v > 60) return 'text-emerald-600';
  if (v >= 25) return 'text-amber-600';
  return 'text-red-500';
}

function num(v: unknown): number {
  const n = Number(v);
  return isNaN(n) ? 0 : n;
}

function fmt(v: unknown) { return num(v).toLocaleString(); }

function relTime(tsMs: number): string {
  const diff = Date.now() - tsMs;
  const s = Math.floor(diff / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function successRate(success: number, attempts: number) {
  if (attempts === 0) return null;
  return pct(success, attempts);
}

// ─── Sub-components ───────────────────────────────────────────────────────────

function KPICard({ icon, label, value, sub, variant = 'default' }: {
  icon: React.ReactNode; label: string; value: string | number;
  sub?: string; variant?: 'default' | 'accent' | 'success' | 'warning' | 'danger';
}) {
  const bg = {
    default: 'bg-background', accent: 'bg-accent/5',
    success: 'bg-emerald-50', warning: 'bg-amber-50', danger: 'bg-red-50',
  }[variant];
  const textColor = {
    default: 'text-foreground', accent: 'text-accent',
    success: 'text-emerald-700', warning: 'text-amber-700', danger: 'text-red-600',
  }[variant];
  return (
    <div className={`rounded-xl border border-border p-3 sm:p-4 ${bg}`}>
      <div className="flex items-center gap-1.5 text-secondary mb-1.5">
        {icon}
        <span className="text-[10px] sm:text-xs font-medium truncate">{label}</span>
      </div>
      <p className={`text-xl sm:text-2xl font-semibold tabular-nums ${textColor}`}>{value}</p>
      {sub && <p className="text-[10px] text-secondary mt-0.5">{sub}</p>}
    </div>
  );
}

function RateCard({ label, success, attempts }: { label: string; success: number; attempts: number }) {
  const rate = successRate(success, attempts);
  return (
    <div className="rounded-xl border border-border p-3 sm:p-4 bg-background">
      <p className="text-[10px] sm:text-xs font-medium text-secondary mb-1.5 flex items-center gap-1">
        <ArrowRight size={12} /> {label}
      </p>
      {rate === null ? (
        <p className="text-xl font-semibold text-secondary">—</p>
      ) : (
        <>
          <p className={`text-xl sm:text-2xl font-bold tabular-nums ${pctColor(rate)}`}>{rate}%</p>
          <p className="text-[10px] text-secondary mt-0.5">{fmt(success)} / {fmt(attempts)}</p>
        </>
      )}
    </div>
  );
}

function FunnelRow({ label, value, max, n }: { label: string; value: number; max: number; n: number }) {
  const width = max > 0 ? Math.max((value / max) * 100, 2) : 2;
  const p = pct(value, max);
  return (
    <div className="flex items-center gap-2 sm:gap-3 py-1">
      <span className="w-5 h-5 rounded-full bg-accent/10 flex items-center justify-center text-[9px] font-bold text-accent shrink-0">{n}</span>
      <span className="text-xs text-foreground w-28 sm:w-40 shrink-0 truncate">{label}</span>
      <div className="flex-1 h-3.5 bg-border/30 rounded-full overflow-hidden hidden sm:block">
        <div className="h-full bg-accent/50 rounded-full transition-all" style={{ width: `${width}%` }} />
      </div>
      <span className="text-xs font-semibold text-foreground tabular-nums w-14 text-right">{fmt(value)}</span>
      <span className={`text-[10px] w-10 text-right font-medium ${pctColor(p)}`}>{p}%</span>
    </div>
  );
}

function SectionHeader({ title, source }: { title: string; source?: string }) {
  return (
    <div className="flex items-center gap-2 mb-3">
      <h2 className="text-[11px] font-semibold uppercase tracking-wider text-secondary">{title}</h2>
      {source && (
        <span className="text-[9px] font-semibold uppercase tracking-widest bg-muted border border-border rounded px-1.5 py-0.5 text-secondary/70">
          {source}
        </span>
      )}
    </div>
  );
}

function Badge({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span className={`inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full font-medium ${ok ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-600'}`}>
      {ok ? <CheckCircle size={11} /> : <XCircle size={11} />} {label}
    </span>
  );
}

function DBWarning({ health }: { health: AdminHealth | null }) {
  if (!health || health.db_available) return null;
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 flex items-start gap-3">
      <AlertTriangle size={18} className="shrink-0 mt-0.5 text-amber-600" />
      <div>
        <p className="font-semibold">No analytics database connected</p>
        <p className="text-xs mt-1 text-amber-800">
          Add a <code className="bg-amber-100 px-1 rounded">DATABASE_URL</code> env var (free Neon Postgres) for production analytics.
          Running locally? Events are written to <code className="bg-amber-100 px-1 rounded">/tmp/mmc_analytics.db</code>.
          All product functionality continues to work normally.
        </p>
      </div>
    </div>
  );
}

// ─── Login screen ─────────────────────────────────────────────────────────────

function LoginScreen({ onSuccess }: { onSuccess: () => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [locked, setLocked] = useState(false);
  const [lockMs, setLockMs] = useState(0);
  const [hasPasswordConfigured, setHasPasswordConfigured] = useState<boolean | null>(null);

  useEffect(() => {
    adminApi.status().then(s => setHasPasswordConfigured(s.has_password_configured)).catch(() => {});
  }, []);

  useEffect(() => {
    if (!locked || lockMs <= 0) return;
    const t = setInterval(() => {
      setLockMs(prev => {
        if (prev <= 1000) { setLocked(false); clearInterval(t); return 0; }
        return prev - 1000;
      });
    }, 1000);
    return () => clearInterval(t);
  }, [locked, lockMs]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password || loading || locked) return;
    setLoading(true);
    setError('');
    try {
      await adminApi.login(password);
      onSuccess();
    } catch (err: unknown) {
      const e = err as { status?: number; message?: string };
      if (e?.status === 429) {
        setLocked(true);
        setLockMs(15 * 60 * 1000);
        setError('Too many failed attempts. Locked for 15 minutes.');
      } else {
        setError(e?.message ?? 'Incorrect password.');
      }
    } finally {
      setLoading(false);
      setPassword('');
    }
  };

  return (
    <div className="min-h-screen bg-background flex items-center justify-center px-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <div className="w-14 h-14 rounded-2xl bg-accent/10 flex items-center justify-center mx-auto mb-4">
            <Lock size={26} className="text-accent" />
          </div>
          <h1 className="text-xl font-semibold text-foreground">Admin Dashboard</h1>
          <p className="text-sm text-secondary mt-2">Server-authenticated analytics portal</p>
        </div>

        {hasPasswordConfigured === false && (
          <div className="mb-4 p-3 rounded-xl border border-amber-200 bg-amber-50 text-xs text-amber-800">
            <strong>No password configured.</strong> Set <code>ADMIN_PASSWORD_HASH</code> in your environment variables.
            Local dev default password is active.
          </div>
        )}

        {locked ? (
          <div className="text-center p-6 border border-red-200 rounded-xl bg-red-50">
            <AlertTriangle size={24} className="text-red-500 mx-auto mb-3" />
            <p className="text-sm font-medium text-red-800 mb-1">Too many failed attempts</p>
            <p className="text-xs text-red-600">Try again in {Math.ceil(lockMs / 60000)} minutes</p>
          </div>
        ) : (
          <form onSubmit={handleLogin} className="space-y-4">
            <input
              type="password"
              value={password}
              onChange={e => setPassword(e.target.value)}
              placeholder="Enter admin password"
              className="w-full px-4 py-3 rounded-xl border border-border bg-background text-foreground focus:ring-2 focus:ring-accent focus:border-transparent outline-none text-sm"
              autoFocus
              disabled={loading}
              autoComplete="current-password"
            />
            {error && (
              <p className="text-sm text-red-600 flex items-center gap-1.5">
                <Shield size={13} /> {error}
              </p>
            )}
            <button
              type="submit"
              disabled={loading || !password}
              className="w-full px-4 py-3 rounded-xl bg-accent text-white font-medium hover:opacity-90 transition-opacity disabled:opacity-50 text-sm"
            >
              {loading ? 'Verifying…' : 'Access Dashboard'}
            </button>
            <p className="text-[11px] text-secondary text-center">
              Session expires after 8 hours · 5 attempts before lockout
            </p>
          </form>
        )}
      </div>
    </div>
  );
}

// ─── Main dashboard component ─────────────────────────────────────────────────

export function AdminDashboard() {
  const [authenticated, setAuthenticated] = useState<boolean | null>(null); // null = checking
  const [tab, setTab] = useState<Tab>('overview');
  const [range, setRange] = useState<DateRange>('all');
  const [trendDays, setTrendDays] = useState<7 | 30 | 90>(30);

  // Server data
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [trends, setTrends] = useState<AdminTrend[]>([]);
  const [events, setEvents] = useState<AdminEvent[]>([]);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [health, setHealth] = useState<AdminHealth | null>(null);
  const [userSearch, setUserSearch] = useState('');
  const [expandedUser, setExpandedUser] = useState<string | null>(null);
  const [userJourney, setUserJourney] = useState<AdminEvent[]>([]);

  // Local fallback data
  const [localAnalytics, setLocalAnalytics] = useState<DailyMetrics[]>(() => loadStore());
  const [localActivity, setLocalActivity] = useState<ActivityEntry[]>(() => loadActivity());

  // Loading / error state
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [loadingEvents, setLoadingEvents] = useState(false);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);

  // Check server auth on mount
  useEffect(() => {
    adminApi.status()
      .then(s => setAuthenticated(s.authenticated))
      .catch(() => setAuthenticated(false));
  }, []);

  const loadOverview = useCallback(async () => {
    setLoadingOverview(true);
    try {
      const [ov, tr, he] = await Promise.all([
        adminApi.overview(range),
        adminApi.trends(trendDays),
        adminApi.health(),
      ]);
      setOverview(ov);
      setTrends(tr.data);
      setHealth(he);
      setGlobalError(null);
    } catch (e: unknown) {
      const err = e as { message?: string };
      setGlobalError(err?.message ?? 'Failed to load analytics data.');
    } finally {
      setLoadingOverview(false);
    }
  }, [range, trendDays]);

  const loadEvents = useCallback(async () => {
    setLoadingEvents(true);
    try {
      const r = await adminApi.events(100);
      setEvents(r.events);
    } catch { /* ignore */ } finally {
      setLoadingEvents(false);
    }
  }, []);

  const loadUsers = useCallback(async () => {
    setLoadingUsers(true);
    try {
      const r = await adminApi.users(100);
      setUsers(r.users);
    } catch { /* ignore */ } finally {
      setLoadingUsers(false);
    }
  }, []);

  useEffect(() => {
    if (!authenticated) return;
    loadOverview();
  }, [authenticated, loadOverview]);

  useEffect(() => {
    if (!authenticated || tab !== 'events') return;
    loadEvents();
  }, [authenticated, tab, loadEvents]);

  useEffect(() => {
    if (!authenticated || tab !== 'users') return;
    loadUsers();
  }, [authenticated, tab, loadUsers]);

  const handleExpandUser = async (userId: string) => {
    if (expandedUser === userId) { setExpandedUser(null); return; }
    setExpandedUser(userId);
    try {
      const r = await adminApi.userJourney(userId);
      setUserJourney(r.events);
    } catch { setUserJourney([]); }
  };

  const refreshAll = () => {
    loadOverview();
    if (tab === 'events') loadEvents();
    if (tab === 'users') loadUsers();
    setLocalAnalytics(loadStore());
    setLocalActivity(loadActivity());
  };

  const handleLogout = async () => {
    await adminApi.logout().catch(() => {});
    setAuthenticated(false);
  };

  // ── Loading / auth states ────────────────────────────────────────────────
  if (authenticated === null) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="flex items-center gap-2 text-secondary text-sm">
          <RefreshCw size={16} className="animate-spin" /> Checking session…
        </div>
      </div>
    );
  }

  if (!authenticated) {
    return <LoginScreen onSuccess={() => { setAuthenticated(true); }} />;
  }

  // ── Computed values ──────────────────────────────────────────────────────
  const p = overview?.period ?? {};
  const t = overview?.today ?? {};

  const visitors = num(p.unique_visitors);
  const toolOpens = num(p.tool_opens);
  const templates = num(p.templates_uploaded);
  const csvImports = num(p.csv_imports);
  const certsGenerated = num(p.certs_generated);
  const certCount = num(p.cert_count);
  const oauthSuccess = num(p.oauth_success);
  const emailAttempts = num(p.email_attempts);
  const emailSuccess = num(p.email_success);
  const emailFailed = num(p.email_failed);

  const filteredUsers = users.filter(u =>
    !userSearch ||
    (u.user_email ?? '').toLowerCase().includes(userSearch.toLowerCase()) ||
    (u.user_id ?? '').includes(userSearch)
  );

  const tabClass = (t: Tab) =>
    `px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${tab === t ? 'bg-accent text-white' : 'text-secondary hover:text-foreground hover:bg-muted'}`;

  return (
    <div className="min-h-screen bg-background">
      <PwaInstallPrompt />

      {/* ── Header ── */}
      <header className="border-b border-border bg-muted/50 px-4 sm:px-6 py-4 sticky top-0 z-10 backdrop-blur-sm">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h1 className="text-base sm:text-lg font-semibold text-foreground flex items-center gap-2">
              <BarChart3 size={18} className="text-accent" /> Analytics Dashboard
            </h1>
            <p className="text-[11px] text-secondary">Internal product analytics · GA4: {GA4_MEASUREMENT_ID}</p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {/* Tab navigation */}
            <div className="flex rounded-lg border border-border overflow-hidden text-xs bg-background">
              {(['overview', 'users', 'events', 'health', 'local'] as Tab[]).map(tb => (
                <button key={tb} onClick={() => setTab(tb)}
                  className={`px-3 py-1.5 transition-colors capitalize ${tab === tb ? 'bg-accent text-white' : 'text-secondary hover:text-foreground'}`}>
                  {tb === 'local' ? 'Local Debug' : tb}
                </button>
              ))}
            </div>
            {/* Date range (only on overview) */}
            {tab === 'overview' && (
              <div className="flex rounded-lg border border-border overflow-hidden text-xs bg-background">
                {(['today', '7d', '30d', 'all'] as DateRange[]).map(r => (
                  <button key={r} onClick={() => setRange(r)}
                    className={`px-3 py-1.5 transition-colors ${range === r ? 'bg-accent text-white' : 'text-secondary hover:text-foreground'}`}>
                    {r === 'today' ? 'Today' : r === '7d' ? '7D' : r === '30d' ? '30D' : 'All'}
                  </button>
                ))}
              </div>
            )}
            <button onClick={refreshAll}
              className="flex items-center gap-1.5 text-xs text-secondary hover:text-foreground transition-colors px-3 py-1.5 rounded-lg hover:bg-muted border border-border">
              <RefreshCw size={12} className={loadingOverview ? 'animate-spin' : ''} /> Refresh
            </button>
            <button onClick={handleLogout}
              className="text-xs text-secondary hover:text-red-600 transition-colors px-3 py-1.5 rounded-lg hover:bg-red-50 border border-border">
              Sign out
            </button>
          </div>
        </div>
      </header>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6 sm:space-y-8">

        {globalError && (
          <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800 flex items-start gap-3">
            <AlertCircle size={16} className="shrink-0 mt-0.5" />
            <span>{globalError}</span>
          </div>
        )}

        <DBWarning health={health} />

        {/* ════════════════════════════════════════════════════════
            TAB: OVERVIEW
        ════════════════════════════════════════════════════════ */}
        {tab === 'overview' && (
          <div className="space-y-8">

            {/* A. Today's snapshot */}
            <section>
              <SectionHeader title="Today" source="Internal Analytics" />
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-3">
                <KPICard icon={<Users size={15} />} label="Visitors" value={fmt(t.unique_visitors)} />
                <KPICard icon={<Zap size={15} />} label="Tool Opens" value={fmt(t.tool_opens)} />
                <KPICard icon={<BarChart3 size={15} />} label="Certs" value={fmt(t.certs_generated)} />
                <KPICard icon={<FileDown size={15} />} label="Downloads" value={fmt(t.zip_downloads)} />
                <KPICard icon={<Shield size={15} />} label="OAuth ✓" value={fmt(t.oauth_success)} />
                <KPICard icon={<Mail size={15} />} label="Emails Sent" value={fmt(t.email_success)} />
                <KPICard icon={<AlertTriangle size={15} />} label="Email Failures" value={fmt(t.email_failed)} variant={num(t.email_failed) > 0 ? 'danger' : 'default'} />
              </div>
            </section>

            {/* B. Period KPIs */}
            <section>
              <SectionHeader title={`Period Totals — ${range === 'today' ? 'Today' : range === '7d' ? 'Last 7 Days' : range === '30d' ? 'Last 30 Days' : 'All Time'}`} source="Internal Analytics" />
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7 gap-3">
                <KPICard icon={<Users size={15} />} label="Unique Visitors" value={fmt(visitors)} variant="accent" />
                <KPICard icon={<Zap size={15} />} label="Tool Opens" value={fmt(toolOpens)} />
                <KPICard icon={<Monitor size={15} />} label="Templates" value={fmt(templates)} />
                <KPICard icon={<TrendingUp size={15} />} label="Certs Generated" value={fmt(certsGenerated)} sub={certCount > 0 ? `${fmt(certCount)} total PDFs` : undefined} />
                <KPICard icon={<Shield size={15} />} label="Google Connected" value={fmt(oauthSuccess)} variant="success" />
                <KPICard icon={<Mail size={15} />} label="Emails Succeeded" value={fmt(emailSuccess)} variant="success" />
                <KPICard icon={<XCircle size={15} />} label="Emails Failed" value={fmt(emailFailed)} variant={emailFailed > 0 ? 'danger' : 'default'} />
              </div>
            </section>

            {/* C. Conversion rates */}
            <section>
              <SectionHeader title="Conversion Rates" source="Internal Analytics" />
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <RateCard label="Visitor → Tool" success={toolOpens} attempts={visitors} />
                <RateCard label="Tool → Certificates" success={certsGenerated} attempts={toolOpens} />
                <RateCard label="OAuth Success Rate" success={num(p.oauth_success)} attempts={num(p.oauth_started)} />
                <RateCard label="Email Success Rate" success={emailSuccess} attempts={emailAttempts} />
              </div>
            </section>

            {/* D. Funnel */}
            <section>
              <SectionHeader title="Product Funnel" source="Internal Analytics" />
              <div className="border border-border rounded-xl p-4 sm:p-6 bg-muted/20 space-y-1.5">
                <FunnelRow label="Unique Visitors" value={visitors} max={visitors} n={1} />
                <FunnelRow label="Tool Opens" value={toolOpens} max={visitors} n={2} />
                <FunnelRow label="Templates Selected" value={templates} max={visitors} n={3} />
                <FunnelRow label="CSV / Sheets Imported" value={csvImports} max={visitors} n={4} />
                <FunnelRow label="Certificates Generated" value={certsGenerated} max={visitors} n={5} />
                <FunnelRow label="Downloads" value={num(p.zip_downloads)} max={visitors} n={6} />
                <FunnelRow label="Google OAuth Success" value={oauthSuccess} max={visitors} n={7} />
                <FunnelRow label="Emails Attempted" value={emailAttempts} max={visitors} n={8} />
                <FunnelRow label="Emails Succeeded" value={emailSuccess} max={visitors} n={9} />
              </div>
            </section>

            {/* E. Daily Trend Chart (text-based bar) */}
            <section>
              <div className="flex items-center justify-between mb-3">
                <SectionHeader title="Daily Trends" source="Internal Analytics" />
                <div className="flex gap-1">
                  {([7, 30, 90] as const).map(d => (
                    <button key={d} onClick={() => setTrendDays(d)}
                      className={`text-xs px-2 py-1 rounded border transition-colors ${trendDays === d ? 'bg-accent text-white border-accent' : 'border-border text-secondary hover:text-foreground'}`}>
                      {d}D
                    </button>
                  ))}
                </div>
              </div>
              {trends.length === 0 ? (
                <p className="text-sm text-secondary">No trend data yet.</p>
              ) : (
                <div className="border border-border rounded-xl overflow-x-auto">
                  <table className="w-full text-xs min-w-[600px]">
                    <thead>
                      <tr className="bg-muted/50 border-b border-border text-left">
                        {['Date', 'Visitors', 'Tool Opens', 'Certs', 'OAuth', 'Emails', 'Failed'].map(h => (
                          <th key={h} className="px-3 py-2 font-medium text-secondary">{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {[...trends].reverse().map(d => (
                        <tr key={d.date} className="border-b border-border/40 hover:bg-muted/20">
                          <td className="px-3 py-2 font-medium text-foreground">{d.date}</td>
                          <td className="px-3 py-2 text-secondary">{fmt(d.unique_visitors)}</td>
                          <td className="px-3 py-2 text-secondary">{fmt(d.tool_opens)}</td>
                          <td className="px-3 py-2 text-secondary">{fmt(d.certs_generated)}</td>
                          <td className="px-3 py-2 text-secondary">{fmt(d.oauth_success)}</td>
                          <td className="px-3 py-2 text-secondary">{fmt(d.email_success)}</td>
                          <td className={`px-3 py-2 ${num(d.email_failed) > 0 ? 'text-red-500 font-medium' : 'text-secondary'}`}>{fmt(d.email_failed)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* F. GA4 section — clearly labelled external */}
            <section className="border-t border-border pt-6">
              <SectionHeader title="Website Traffic" source="GA4 — External" />
              <div className="rounded-xl border border-border bg-muted/10 p-5">
                <p className="text-sm text-secondary mb-4">
                  GA4 tracks website traffic, sessions, device info, and acquisition channels.
                  It is the source of truth for visitor numbers — internal analytics tracks
                  product actions only (tool opens, certs, emails) and may show fewer users
                  than GA4 because most visitors never reach a tracked product event.
                </p>
                <div className="flex flex-wrap gap-2 text-xs">
                  <a href="https://analytics.google.com" target="_blank" rel="noopener noreferrer"
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border hover:border-accent text-foreground transition-colors">
                    <ExternalLink size={12} /> GA4 Dashboard
                  </a>
                  <a href="https://tagmanager.google.com" target="_blank" rel="noopener noreferrer"
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border hover:border-accent text-foreground transition-colors">
                    <ExternalLink size={12} /> GTM Container
                  </a>
                  <a href="https://search.google.com/search-console" target="_blank" rel="noopener noreferrer"
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border hover:border-accent text-foreground transition-colors">
                    <ExternalLink size={12} /> Search Console
                  </a>
                </div>
                <div className="mt-4 p-3 bg-amber-50 border border-amber-100 rounded-lg text-xs text-amber-800">
                  <strong>Why GA4 shows more users than internal analytics:</strong> GA4 fires on
                  every page load automatically. Internal analytics only records users who perform
                  a product action (open tool, upload template, etc.). A visitor who reads the
                  landing page and leaves will appear in GA4 but not in internal product analytics.
                  This is expected and correct behaviour — they are different measurements.
                </div>
              </div>
            </section>

          </div>
        )}

        {/* ════════════════════════════════════════════════════════
            TAB: USERS
        ════════════════════════════════════════════════════════ */}
        {tab === 'users' && (
          <div className="space-y-6">
            <SectionHeader title="Authenticated Users" source="Internal Analytics" />

            <div className="relative">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-secondary" />
              <input
                type="text"
                placeholder="Search by email or user ID…"
                value={userSearch}
                onChange={e => setUserSearch(e.target.value)}
                className="w-full pl-9 pr-4 py-2 rounded-lg border border-border bg-background text-sm outline-none focus:ring-2 focus:ring-accent"
              />
            </div>

            {loadingUsers ? (
              <p className="text-sm text-secondary">Loading users…</p>
            ) : filteredUsers.length === 0 ? (
              <p className="text-sm text-secondary">No authenticated users recorded yet.</p>
            ) : (
              <div className="space-y-2">
                {filteredUsers.map(u => {
                  const emailRate = successRate(u.total_email_success, u.total_email_attempts);
                  const isExpanded = expandedUser === u.user_id;
                  return (
                    <div key={u.user_id} className="border border-border rounded-xl overflow-hidden">
                      <button
                        onClick={() => handleExpandUser(u.user_id)}
                        className="w-full px-4 py-3 flex items-center justify-between gap-4 hover:bg-muted/30 transition-colors text-left"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-8 h-8 rounded-full bg-accent/10 flex items-center justify-center shrink-0">
                            <Users size={14} className="text-accent" />
                          </div>
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-foreground truncate">
                              {u.user_email ?? `User ${u.user_id}`}
                            </p>
                            <p className="text-[10px] text-secondary">
                              First: {u.first_seen ? relTime(u.first_seen) : '—'} · Last: {u.last_active ? relTime(u.last_active) : '—'}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-3 shrink-0 text-xs text-secondary">
                          {u.google_authed ? <Badge ok label="Google" /> : null}
                          <span>{fmt(u.total_certs)} certs</span>
                          <span className={emailRate !== null && emailRate < 80 ? 'text-red-500 font-medium' : ''}>
                            {fmt(u.total_email_success)}/{fmt(u.total_email_attempts)} emails
                          </span>
                          {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                        </div>
                      </button>

                      {isExpanded && (
                        <div className="border-t border-border bg-muted/10 px-4 py-3">
                          <p className="text-[11px] font-semibold uppercase tracking-wider text-secondary mb-2">
                            Event Timeline
                          </p>
                          {userJourney.length === 0 ? (
                            <p className="text-xs text-secondary">No events recorded.</p>
                          ) : (
                            <div className="space-y-1 max-h-64 overflow-y-auto">
                              {userJourney.map((ev, i) => (
                                <div key={i} className="flex items-start gap-2 text-xs py-1 border-b border-border/20 last:border-0">
                                  <span className="text-secondary shrink-0 w-20 text-right tabular-nums">{ev.ts ? relTime(ev.ts) : '—'}</span>
                                  <span className={`font-semibold ${ev.success === 0 ? 'text-red-500' : 'text-accent'}`}>{ev.event_name}</span>
                                  {ev.error_code && <span className="text-red-400 text-[10px]">({ev.error_code})</span>}
                                  <span className="text-secondary/50 text-[10px]">{ev.source}</span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ════════════════════════════════════════════════════════
            TAB: EVENTS
        ════════════════════════════════════════════════════════ */}
        {tab === 'events' && (
          <div className="space-y-4">
            <SectionHeader title="Recent Events Feed" source="Internal Analytics" />
            {loadingEvents ? (
              <p className="text-sm text-secondary">Loading events…</p>
            ) : events.length === 0 ? (
              <p className="text-sm text-secondary">No events recorded yet.</p>
            ) : (
              <div className="border border-border rounded-xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-xs min-w-[600px]">
                    <thead>
                      <tr className="bg-muted/50 border-b border-border">
                        {['Time', 'Event', 'Source', 'Status', 'Error', 'Visitor', 'Session'].map(h => (
                          <th key={h} className="px-3 py-2 text-left font-medium text-secondary">{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {events.map(ev => (
                        <tr key={ev.id} className="border-b border-border/40 hover:bg-muted/20">
                          <td className="px-3 py-2 text-secondary tabular-nums">{ev.ts ? relTime(ev.ts) : '—'}</td>
                          <td className="px-3 py-2 font-medium text-foreground">{ev.event_name}</td>
                          <td className="px-3 py-2 text-secondary">{ev.source}</td>
                          <td className="px-3 py-2">
                            {ev.success === 0
                              ? <span className="text-red-500 font-medium">failed</span>
                              : <span className="text-emerald-600">ok</span>}
                          </td>
                          <td className="px-3 py-2 text-red-400">{ev.error_code ?? ''}</td>
                          <td className="px-3 py-2 text-secondary font-mono">{ev.visitor_id ? ev.visitor_id.slice(0, 8) : '—'}</td>
                          <td className="px-3 py-2 text-secondary font-mono">{ev.session_id ? ev.session_id.slice(0, 8) : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ════════════════════════════════════════════════════════
            TAB: HEALTH
        ════════════════════════════════════════════════════════ */}
        {tab === 'health' && (
          <div className="space-y-6">
            <SectionHeader title="System Health" source="Internal Analytics" />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* Analytics DB */}
              <div className="border border-border rounded-xl p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <Database size={16} className="text-accent" />
                  <span className="text-sm font-semibold text-foreground">Analytics Database</span>
                </div>
                {health ? (
                  <div className="space-y-2 text-sm">
                    <div className="flex justify-between">
                      <span className="text-secondary">Status</span>
                      <Badge ok={health.db_available} label={health.db_available ? 'Connected' : 'Unavailable'} />
                    </div>
                    <div className="flex justify-between">
                      <span className="text-secondary">Backend</span>
                      <span className="font-medium text-foreground capitalize">{health.backend}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-secondary">Total Events</span>
                      <span className="font-medium text-foreground">{fmt(health.total_events)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-secondary">Module Ready</span>
                      <Badge ok={health.analytics_module_ready} label={health.analytics_module_ready ? 'Yes' : 'No'} />
                    </div>
                    {!health.db_available && (
                      <div className="mt-2 p-3 bg-amber-50 border border-amber-100 rounded-lg text-xs text-amber-800">
                        To enable persistent analytics, add a free{' '}
                        <a href="https://neon.tech" target="_blank" rel="noopener noreferrer" className="underline">Neon Postgres</a>{' '}
                        database and set <code>DATABASE_URL</code> in your Vercel environment variables.
                      </div>
                    )}
                  </div>
                ) : <p className="text-sm text-secondary">Loading…</p>}
              </div>

              {/* Admin auth */}
              <div className="border border-border rounded-xl p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <Shield size={16} className="text-accent" />
                  <span className="text-sm font-semibold text-foreground">Admin Authentication</span>
                </div>
                <div className="space-y-2 text-sm">
                  <div className="flex justify-between">
                    <span className="text-secondary">Session</span>
                    <Badge ok label="Authenticated" />
                  </div>
                  <div className="flex justify-between">
                    <span className="text-secondary">Password Env Var</span>
                    <Badge ok={health?.password_configured ?? false}
                      label={health?.password_configured ? 'Configured' : 'Using dev default'} />
                  </div>
                  {!health?.password_configured && (
                    <div className="mt-2 p-3 bg-amber-50 border border-amber-100 rounded-lg text-xs text-amber-800">
                      Set <code>ADMIN_PASSWORD_HASH</code> in your environment. Generate with:<br />
                      <code className="block mt-1 bg-amber-100 rounded p-1">
                        python3 -c "import hmac,hashlib; print(hmac.new(b&apos;mmc_admin_v2&apos;, b&apos;YOUR_PASSWORD&apos;, hashlib.sha256).hexdigest())"
                      </code>
                    </div>
                  )}
                </div>
              </div>

              {/* OAuth / Email health */}
              <div className="border border-border rounded-xl p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <Wifi size={16} className="text-accent" />
                  <span className="text-sm font-semibold text-foreground">OAuth & Email (All Time)</span>
                </div>
                <div className="space-y-2 text-sm">
                  {[
                    { label: 'OAuth Success Rate', success: num(overview?.period.oauth_success), attempts: num(overview?.period.oauth_started) },
                    { label: 'Email Success Rate', success: num(overview?.period.email_success), attempts: num(overview?.period.email_attempts) },
                  ].map(({ label, success, attempts }) => {
                    const rate = successRate(success, attempts);
                    return (
                      <div key={label} className="flex justify-between items-center">
                        <span className="text-secondary">{label}</span>
                        {rate === null
                          ? <span className="text-secondary">No data</span>
                          : <span className={`font-semibold ${pctColor(rate)}`}>{rate}%</span>}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Quick links */}
              <div className="border border-border rounded-xl p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <Server size={16} className="text-accent" />
                  <span className="text-sm font-semibold text-foreground">Quick Links</span>
                </div>
                <div className="flex flex-wrap gap-2 text-xs">
                  {[
                    { href: 'https://analytics.google.com', label: 'GA4 Dashboard' },
                    { href: 'https://tagmanager.google.com', label: 'GTM' },
                    { href: 'https://vercel.com/dashboard', label: 'Vercel' },
                    { href: 'https://neon.tech', label: 'Neon DB' },
                    { href: 'https://github.com/akshatthakur22/MailMyCertficate', label: 'GitHub' },
                  ].map(({ href, label }) => (
                    <a key={label} href={href} target="_blank" rel="noopener noreferrer"
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border hover:border-accent text-foreground transition-colors">
                      <ExternalLink size={11} /> {label}
                    </a>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ════════════════════════════════════════════════════════
            TAB: LOCAL DEBUG  (localStorage — this browser only)
        ════════════════════════════════════════════════════════ */}
        {tab === 'local' && (
          <div className="space-y-6">
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              <strong>⚠ Local Browser Data Only</strong>
              <p className="text-xs mt-1 text-amber-800">
                This tab shows analytics stored in <code>localStorage</code> on <em>this browser only</em>.
                It does not represent all users. It is kept for debugging purposes only.
                Your admin dashboard now reads from the central backend database above.
              </p>
            </div>

            <section>
              <SectionHeader title="localStorage Activity Log (this browser)" />
              <div className="border border-border rounded-xl p-3 bg-muted/20 max-h-80 overflow-y-auto space-y-1">
                {localActivity.length === 0 ? (
                  <p className="text-sm text-secondary text-center py-6">No local activity recorded.</p>
                ) : [...localActivity].reverse().slice(0, 50).map((entry, i) => (
                  <div key={i} className="flex items-start gap-2 py-1.5 border-b border-border/20 last:border-0 text-xs">
                    <span className="text-secondary shrink-0 w-14 text-right tabular-nums">{relTime(entry.ts)}</span>
                    <span className="font-semibold text-accent break-all">{entry.event}</span>
                    {entry.meta && <span className="text-secondary/60 truncate">{entry.meta}</span>}
                  </div>
                ))}
              </div>
            </section>

            <section>
              <SectionHeader title="localStorage Daily Stats (this browser)" />
              {localAnalytics.length === 0 ? (
                <p className="text-sm text-secondary">No local analytics data.</p>
              ) : (
                <div className="border border-border rounded-xl overflow-x-auto">
                  <table className="w-full text-xs min-w-[500px]">
                    <thead>
                      <tr className="bg-muted/50 border-b border-border">
                        {['Date', 'Views', 'Tool', 'Certs', 'Downloads', 'Emails'].map(h => (
                          <th key={h} className="px-3 py-2 text-left font-medium text-secondary">{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {[...localAnalytics].reverse().slice(0, 30).map(d => (
                        <tr key={d.date} className="border-b border-border/40">
                          <td className="px-3 py-2 font-medium">{d.date}</td>
                          <td className="px-3 py-2 text-secondary">{fmt(d.page_views)}</td>
                          <td className="px-3 py-2 text-secondary">{fmt(d.tool_opens)}</td>
                          <td className="px-3 py-2 text-secondary">{fmt(d.certificates_generated)}</td>
                          <td className="px-3 py-2 text-secondary">{fmt(d.zip_downloads)}</td>
                          <td className="px-3 py-2 text-secondary">{fmt(d.emails_sent)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        )}

      </div>
    </div>
  );
}
