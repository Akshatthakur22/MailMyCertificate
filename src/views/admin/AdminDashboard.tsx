'use client';

/**
 * AdminDashboard — people-based analytics for MailMyCertificate.
 *
 * Every number counts distinct people (one visitor ID per browser), not
 * clicks. Tabs:
 *   - Overview: active users today / 7 / 30 days, daily chart, people funnel
 *   - Sources:  where visitors came from (source, campaign, landing page,
 *               country) and how far each group got
 *   - People:   searchable signed-in users and anonymous visitors, each with
 *               a full timeline of what they did
 *   - Health:   database and admin configuration status
 *
 * Auth is a server-side admin session; every /api/admin/* route checks it.
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import {
  Lock, BarChart3, Users, Mail, RefreshCw, AlertTriangle, Shield, Globe,
  ExternalLink, CheckCircle, XCircle, AlertCircle, Database, Search,
  FileDown, UserCheck, Compass, X, ChevronLeft, ChevronRight,
} from 'lucide-react';
import { GA4_MEASUREMENT_ID } from '@/config/analytics';
import { PwaInstallPrompt } from '@/components/admin/PwaInstallPrompt';
import {
  adminApi,
  type AdminRange,
  type AdminOverview,
  type AdminDailyActive,
  type AdminBreakdownRow,
  type BreakdownDimension,
  type AdminUser,
  type AdminVisitor,
  type AdminJourney,
  type AdminJourneyEvent,
  type AdminAttribution,
  type AdminHealth,
} from '@/services/analyticsService';

// ─── Types ────────────────────────────────────────────────────────────────────

type Tab = 'overview' | 'sources' | 'people' | 'health';
type PeopleView = 'users' | 'visitors';
type Who = { userId?: string; visitorId?: string };

const RANGES: { value: AdminRange; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: '90d', label: '90 days' },
  { value: 'all', label: 'All time' },
];

const DIMENSIONS: { value: BreakdownDimension; label: string }[] = [
  { value: 'source', label: 'Source' },
  { value: 'campaign', label: 'Campaign' },
  { value: 'landing', label: 'Landing page' },
  { value: 'country', label: 'Country' },
];

const PAGE_SIZE = 50;

// ─── Helpers ──────────────────────────────────────────────────────────────────

function pct(n: number, d: number) { return d === 0 ? 0 : Math.round((n / d) * 100); }

function num(v: unknown): number {
  const n = Number(v);
  return isNaN(n) ? 0 : n;
}

function fmt(v: unknown) { return num(v).toLocaleString(); }

function relTime(tsMs: number): string {
  const s = Math.floor((Date.now() - tsMs) / 1000);
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  return new Date(tsMs).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function dateTime(tsMs: number): string {
  return new Date(tsMs).toLocaleString(undefined, {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

let regionNames: Intl.DisplayNames | null = null;
function countryName(code?: string | null): string {
  if (!code) return '—';
  try {
    regionNames ??= new Intl.DisplayNames(['en'], { type: 'region' });
    return regionNames.of(code) ?? code;
  } catch {
    return code;
  }
}

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return debounced;
}

/** Furthest funnel step a visitor reached, in plain words. */
function stageOf(v: AdminVisitor): { label: string; tone: string } {
  if (v.sent) return { label: 'Sent emails', tone: 'bg-emerald-100 text-emerald-700' };
  if (v.signed_in) return { label: 'Signed in', tone: 'bg-emerald-50 text-emerald-700' };
  if (v.generated) return { label: 'Generated', tone: 'bg-accent/10 text-accent' };
  if (v.data) return { label: 'Imported data', tone: 'bg-amber-50 text-amber-700' };
  if (v.tool) return { label: 'Opened tool', tone: 'bg-amber-50 text-amber-700' };
  return { label: 'Just visited', tone: 'bg-muted text-secondary' };
}

/** Plain-language description of one timeline event. */
function describeEvent(ev: AdminJourneyEvent): { text: string; tone: 'ok' | 'bad' | 'neutral' } {
  const m = ev.meta ?? {};
  const count = typeof m.certificates_count === 'number' ? m.certificates_count : null;
  switch (ev.event_name) {
    case 'page_viewed': return { text: `Viewed ${typeof m.path === 'string' ? m.path : 'a page'}`, tone: 'neutral' };
    case 'tool_opened': return { text: 'Opened the tool', tone: 'neutral' };
    case 'returning_user': return { text: 'Came back to the tool', tone: 'neutral' };
    case 'template_selected': return { text: 'Chose a certificate template', tone: 'neutral' };
    case 'field_editor_opened': return { text: 'Positioned text on the template', tone: 'neutral' };
    case 'csv_uploaded': return { text: 'Imported participant data', tone: 'ok' };
    case 'csv_import_failed': return { text: 'Participant data import failed', tone: 'bad' };
    case 'certificate_generation_started': return { text: 'Started generating certificates', tone: 'neutral' };
    case 'certificate_generated': return { text: count ? `Generated ${count} certificates` : 'Generated certificates', tone: 'ok' };
    case 'certificate_generation_failed': return { text: 'Certificate generation failed', tone: 'bad' };
    case 'certificate_downloaded': return { text: 'Downloaded certificates', tone: 'ok' };
    case 'google_oauth_started': return { text: 'Started Google sign-in', tone: 'neutral' };
    case 'google_oauth_success': return { text: 'Signed in with Google', tone: 'ok' };
    case 'google_oauth_failed': return { text: 'Google sign-in failed', tone: 'bad' };
    case 'email_batch_started': return { text: 'Started sending certificate emails', tone: 'neutral' };
    case 'email_send_started': return { text: 'Sending a certificate email', tone: 'neutral' };
    case 'email_send_completed': return { text: 'Sent a certificate email', tone: 'ok' };
    case 'email_send_failed': return { text: `Certificate email failed${ev.error_code ? ` (${ev.error_code})` : ''}`, tone: 'bad' };
    default: return { text: ev.event_name.replace(/_/g, ' '), tone: 'neutral' };
  }
}

/** Collapse runs of the same step ("Sent a certificate email ×25"). */
function groupTimeline(events: AdminJourneyEvent[]) {
  const groups: { first: AdminJourneyEvent; last: AdminJourneyEvent; text: string; tone: string; count: number }[] = [];
  for (const ev of events) {
    if (ev.event_name === 'email_send_started') continue; // always followed by completed/failed
    const { text, tone } = describeEvent(ev);
    const prev = groups[groups.length - 1];
    if (prev && prev.text === text) {
      prev.count += 1;
      prev.last = ev;
    } else {
      groups.push({ first: ev, last: ev, text, tone, count: 1 });
    }
  }
  return groups.reverse(); // newest first
}

// ─── Small components ─────────────────────────────────────────────────────────

function KPICard({ icon, label, value, sub, variant = 'default' }: {
  icon: React.ReactNode; label: string; value: string | number;
  sub?: string; variant?: 'default' | 'accent' | 'success' | 'danger';
}) {
  const bg = { default: 'bg-background', accent: 'bg-accent/5', success: 'bg-emerald-50', danger: 'bg-red-50' }[variant];
  const text = { default: 'text-foreground', accent: 'text-accent', success: 'text-emerald-700', danger: 'text-red-600' }[variant];
  return (
    <div className={`rounded-xl border border-border p-3 sm:p-4 ${bg}`}>
      <div className="flex items-center gap-1.5 text-secondary mb-1.5">
        {icon}
        <span className="text-[10px] sm:text-xs font-medium truncate">{label}</span>
      </div>
      <p className={`text-xl sm:text-2xl font-semibold tabular-nums ${text}`}>{value}</p>
      {sub && <p className="text-[10px] sm:text-[11px] text-secondary mt-0.5">{sub}</p>}
    </div>
  );
}

function SectionHeader({ title, hint, right }: { title: string; hint?: string; right?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-2 mb-3">
      <div>
        <h2 className="text-[11px] font-semibold uppercase tracking-wider text-secondary">{title}</h2>
        {hint && <p className="text-[11px] text-secondary/80 mt-0.5">{hint}</p>}
      </div>
      {right}
    </div>
  );
}

function Segmented<T extends string | number>({ options, value, onChange }: {
  options: { value: T; label: string }[]; value: T; onChange: (v: T) => void;
}) {
  return (
    <div className="flex rounded-lg border border-border overflow-hidden text-xs bg-background">
      {options.map(o => (
        <button key={String(o.value)} onClick={() => onChange(o.value)}
          className={`px-3 py-1.5 transition-colors whitespace-nowrap ${value === o.value ? 'bg-accent text-white' : 'text-secondary hover:text-foreground'}`}>
          {o.label}
        </button>
      ))}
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

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="text-xs text-secondary py-8 text-center">{children}</p>;
}

function Pager({ offset, total, onChange }: { offset: number; total: number; onChange: (o: number) => void }) {
  if (total <= PAGE_SIZE) return null;
  return (
    <div className="flex items-center justify-end gap-2 text-xs text-secondary pt-3">
      <span>{fmt(offset + 1)}–{fmt(Math.min(offset + PAGE_SIZE, total))} of {fmt(total)}</span>
      <button disabled={offset === 0} onClick={() => onChange(Math.max(offset - PAGE_SIZE, 0))}
        className="p-1 rounded border border-border disabled:opacity-40 hover:bg-muted"><ChevronLeft size={14} /></button>
      <button disabled={offset + PAGE_SIZE >= total} onClick={() => onChange(offset + PAGE_SIZE)}
        className="p-1 rounded border border-border disabled:opacity-40 hover:bg-muted"><ChevronRight size={14} /></button>
    </div>
  );
}

function SourceCell({ a }: { a: AdminAttribution }) {
  if (!a.source) return <span className="text-secondary">—</span>;
  return (
    <span title={[a.referrer_host, a.utm_campaign && `campaign: ${a.utm_campaign}`].filter(Boolean).join(' · ')}>
      {a.source}
      {a.utm_campaign && <span className="text-secondary"> · {a.utm_campaign}</span>}
    </span>
  );
}

// ─── Daily visitors chart ─────────────────────────────────────────────────────

function DailyChart({ data }: { data: AdminDailyActive[] }) {
  const max = Math.max(1, ...data.map(d => d.active));
  if (data.every(d => d.active === 0)) return <Empty>No visitors in this period yet.</Empty>;
  return (
    <div>
      <div className="flex items-end gap-[2px] h-40">
        {data.map(d => (
          <div key={d.date} className="flex-1 flex flex-col justify-end h-full group relative"
            title={`${d.date}: ${d.active} visitors (${d.new} new, ${d.returning} returning)`}>
            <div className="bg-accent/35 rounded-t-sm" style={{ height: `${(d.returning / max) * 100}%` }} />
            <div className="bg-accent" style={{ height: `${(d.new / max) * 100}%` }} />
          </div>
        ))}
      </div>
      <div className="flex justify-between text-[10px] text-secondary mt-1.5">
        <span>{data[0]?.date}</span>
        <span className="flex items-center gap-3">
          <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-accent" /> New</span>
          <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-accent/35" /> Returning</span>
          <span>Peak {fmt(max)}/day</span>
        </span>
        <span>{data[data.length - 1]?.date}</span>
      </div>
    </div>
  );
}

// ─── People funnel ────────────────────────────────────────────────────────────

function Funnel({ steps }: { steps: AdminOverview['funnel'] }) {
  const top = steps[0]?.people ?? 0;
  if (top === 0) return <Empty>No visitors in this period yet.</Empty>;
  return (
    <div className="space-y-1.5">
      {steps.map((s, i) => {
        const prev = i === 0 ? s.people : steps[i - 1].people;
        const drop = i === 0 ? null : 100 - pct(s.people, prev);
        return (
          <div key={s.key} className="flex items-center gap-2 sm:gap-3">
            <span className="w-5 h-5 rounded-full bg-accent/10 flex items-center justify-center text-[9px] font-bold text-accent shrink-0">{i + 1}</span>
            <span className="text-xs text-foreground w-36 sm:w-48 shrink-0 truncate">{s.label}</span>
            <div className="flex-1 h-4 bg-border/30 rounded-full overflow-hidden hidden sm:block">
              <div className="h-full bg-accent/60 rounded-full" style={{ width: `${Math.max(pct(s.people, top), 1)}%` }} />
            </div>
            <span className="text-xs font-semibold tabular-nums w-14 text-right">{fmt(s.people)}</span>
            <span className="text-[10px] tabular-nums w-12 text-right text-secondary">{pct(s.people, top)}%</span>
            <span className={`text-[10px] tabular-nums w-16 text-right ${drop && drop > 50 ? 'text-red-500' : 'text-secondary'}`}>
              {drop === null ? '' : drop > 0 ? `−${drop}%` : 'no loss'}
            </span>
          </div>
        );
      })}
      <p className="text-[10px] text-secondary pt-1">
        % = share of all visitors · −% = people lost since the previous step
      </p>
    </div>
  );
}

// ─── Journey panel ────────────────────────────────────────────────────────────

function JourneyPanel({ who, onClose }: { who: Who; onClose: () => void }) {
  const [data, setData] = useState<AdminJourney | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    adminApi.journey(who)
      .then(r => { if (alive) setData(r); })
      .catch(e => { if (alive) setError(e?.message ?? 'Could not load timeline.'); });
    return () => { alive = false; };
  }, [who]);

  const a = data?.attribution ?? {};
  const groups = data ? groupTimeline(data.events) : [];

  return (
    <div className="fixed inset-0 z-30 flex justify-end bg-black/20" onClick={onClose}>
      <aside className="w-full max-w-lg h-full bg-background border-l border-border overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="sticky top-0 bg-background border-b border-border px-5 py-4 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-foreground truncate">
              {data?.user_email ?? (data ? 'Anonymous visitor' : 'Loading…')}
            </p>
            <p className="text-[11px] text-secondary truncate">
              {data?.visitor_ids?.length ? `${data.visitor_ids.length} browser${data.visitor_ids.length > 1 ? 's' : ''} · ` : ''}
              {who.userId ? `user ${who.userId}` : `visitor ${who.visitorId}`}
            </p>
          </div>
          <button onClick={onClose} className="p-1 rounded hover:bg-muted text-secondary"><X size={16} /></button>
        </div>

        <div className="px-5 py-4 space-y-5">
          {error && <p className="text-xs text-red-600">{error}</p>}
          {data && (
            <>
              <div className="grid grid-cols-2 gap-2 text-xs">
                {[
                  ['Came from', a.source ?? 'Unknown (before source tracking)'],
                  ['Referring site', a.referrer_host ?? '—'],
                  ['Campaign', [a.utm_campaign, a.utm_medium].filter(Boolean).join(' · ') || '—'],
                  ['Landing page', a.landing_path ?? '—'],
                  ['Country', countryName(a.country)],
                  ['Events recorded', fmt(data.events.length)],
                ].map(([k, v]) => (
                  <div key={k} className="rounded-lg border border-border px-3 py-2">
                    <p className="text-[10px] text-secondary">{k}</p>
                    <p className="text-foreground truncate" title={String(v)}>{v}</p>
                  </div>
                ))}
              </div>

              <div>
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-secondary mb-2">Timeline · newest first</h3>
                {groups.length === 0 ? <Empty>No activity recorded.</Empty> : (
                  <ol className="relative border-l border-border ml-1.5 space-y-3">
                    {groups.map((g, i) => (
                      <li key={i} className="pl-4 relative">
                        <span className={`absolute -left-[5px] top-1.5 w-2 h-2 rounded-full ${g.tone === 'ok' ? 'bg-emerald-500' : g.tone === 'bad' ? 'bg-red-500' : 'bg-border'}`} />
                        <p className="text-xs text-foreground">
                          {g.text}{g.count > 1 && <span className="text-secondary"> ×{g.count}</span>}
                        </p>
                        <p className="text-[10px] text-secondary">
                          {g.count > 1 ? `${dateTime(g.first.ts)} → ${dateTime(g.last.ts)}` : dateTime(g.first.ts)}
                        </p>
                      </li>
                    ))}
                  </ol>
                )}
                {data.events.length >= 500 && (
                  <p className="text-[10px] text-secondary mt-3">Showing the latest 500 events.</p>
                )}
              </div>
            </>
          )}
        </div>
      </aside>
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

// ─── Main dashboard ───────────────────────────────────────────────────────────

export function AdminDashboard() {
  const [authenticated, setAuthenticated] = useState<boolean | null>(null); // null = checking
  const [tab, setTab] = useState<Tab>('overview');
  const [range, setRange] = useState<AdminRange>('30d');
  const [chartDays, setChartDays] = useState<7 | 30 | 90>(30);
  const [dimension, setDimension] = useState<BreakdownDimension>('source');
  const [peopleView, setPeopleView] = useState<PeopleView>('users');
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [who, setWho] = useState<Who | null>(null);
  const debouncedQuery = useDebounced(query.trim(), 300);

  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [daily, setDaily] = useState<AdminDailyActive[]>([]);
  const [breakdown, setBreakdown] = useState<AdminBreakdownRow[]>([]);
  const [users, setUsers] = useState<{ users: AdminUser[]; total: number } | null>(null);
  const [visitors, setVisitors] = useState<{ visitors: AdminVisitor[]; total: number } | null>(null);
  const [health, setHealth] = useState<AdminHealth | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const requestId = useRef(0);

  useEffect(() => {
    adminApi.status()
      .then(s => setAuthenticated(s.authenticated))
      .catch(() => setAuthenticated(false));
  }, []);

  /** Run a loader; ignore results of requests that a newer one replaced. */
  const run = useCallback(async (load: () => Promise<void>) => {
    const id = ++requestId.current;
    setLoading(true);
    try {
      await load();
      if (id === requestId.current) setError(null);
    } catch (e: unknown) {
      const err = e as { status?: number; message?: string };
      if (err?.status === 401) { setAuthenticated(false); return; }
      if (id === requestId.current) setError(err?.message ?? 'Failed to load analytics data.');
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!authenticated) return;
    if (tab === 'overview') {
      run(async () => {
        const [ov, tr] = await Promise.all([adminApi.overview(range), adminApi.traffic(chartDays)]);
        setOverview(ov);
        setDaily(tr.data);
      });
    } else if (tab === 'sources') {
      run(async () => { setBreakdown((await adminApi.breakdown(dimension, range)).rows); });
    } else if (tab === 'people') {
      run(async () => {
        if (peopleView === 'users') setUsers(await adminApi.users(debouncedQuery, PAGE_SIZE, offset));
        else setVisitors(await adminApi.visitors(debouncedQuery, PAGE_SIZE, offset));
      });
    } else {
      run(async () => { setHealth(await adminApi.health()); });
    }
  }, [authenticated, tab, range, chartDays, dimension, peopleView, debouncedQuery, offset, reloadKey, run]);

  const handleLogout = async () => {
    await adminApi.logout().catch(() => {});
    setAuthenticated(false);
  };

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
    return <LoginScreen onSuccess={() => setAuthenticated(true)} />;
  }

  const active = overview?.active;
  const volume = overview?.volume ?? {};
  const emailsSent = num(volume.email_success);
  const emailsFailed = num(volume.email_failed);
  const rangeLabel = RANGES.find(r => r.value === range)?.label.toLowerCase() ?? '';

  return (
    <div className="min-h-screen bg-background">
      <PwaInstallPrompt />

      {/* ── Header ── */}
      <header className="border-b border-border bg-muted/50 px-4 sm:px-6 py-4 sticky top-0 z-20 backdrop-blur-sm">
        <div className="max-w-7xl mx-auto flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <h1 className="text-base sm:text-lg font-semibold text-foreground flex items-center gap-2">
              <BarChart3 size={18} className="text-accent" /> MailMyCertificate analytics
            </h1>
            <p className="text-[11px] text-secondary">Counts people, not clicks · one visitor = one browser</p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <Segmented<Tab> value={tab} onChange={setTab} options={[
              { value: 'overview', label: 'Overview' },
              { value: 'sources', label: 'Sources' },
              { value: 'people', label: 'People' },
              { value: 'health', label: 'Health' },
            ]} />
            {(tab === 'overview' || tab === 'sources') && (
              <Segmented<AdminRange> value={range} onChange={setRange} options={RANGES} />
            )}
            <button onClick={() => setReloadKey(k => k + 1)}
              className="flex items-center gap-1.5 text-xs text-secondary hover:text-foreground px-3 py-1.5 rounded-lg hover:bg-muted border border-border">
              <RefreshCw size={12} className={loading ? 'animate-spin' : ''} /> Refresh
            </button>
            <button onClick={handleLogout}
              className="text-xs text-secondary hover:text-red-600 px-3 py-1.5 rounded-lg hover:bg-red-50 border border-border">
              Sign out
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-8">
        {error && (
          <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800 flex items-start gap-3">
            <AlertCircle size={16} className="shrink-0 mt-0.5" /> <span>{error}</span>
          </div>
        )}
        {overview && !overview.db_available && tab === 'overview' && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 flex items-start gap-3">
            <AlertTriangle size={18} className="shrink-0 mt-0.5 text-amber-600" />
            <p>No analytics database connected. Set <code>DATABASE_URL</code> in the environment.</p>
          </div>
        )}

        {/* ═══════════════ OVERVIEW ═══════════════ */}
        {tab === 'overview' && (
          <>
            <section>
              <SectionHeader title="Active users" hint="Distinct people who did anything on the site" />
              <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
                <KPICard icon={<Users size={14} />} label="Today" value={fmt(active?.today)} sub={`${fmt(active?.new_today)} new`} variant="accent" />
                <KPICard icon={<Users size={14} />} label="Last 7 days" value={fmt(active?.last_7_days)} sub={`${fmt(active?.new_7_days)} new`} />
                <KPICard icon={<Users size={14} />} label="Last 30 days" value={fmt(active?.last_30_days)} sub={`${fmt(active?.new_30_days)} new`} />
                <KPICard icon={<Globe size={14} />} label="All time" value={fmt(active?.all_time)} sub="unique visitors" />
                <KPICard icon={<UserCheck size={14} />} label="Signed in with Google" value={fmt(active?.signed_in_users)} sub="all time" variant="success" />
              </div>
            </section>

            <section className="rounded-xl border border-border p-4 sm:p-5">
              <SectionHeader title="Visitors per day" hint="Hover a bar for the exact numbers"
                right={<Segmented<7 | 30 | 90> value={chartDays} onChange={setChartDays}
                  options={[{ value: 7, label: '7d' }, { value: 30, label: '30d' }, { value: 90, label: '90d' }]} />} />
              <DailyChart data={daily} />
            </section>

            <section className="rounded-xl border border-border p-4 sm:p-5">
              <SectionHeader title={`How far people got · ${rangeLabel}`}
                hint="Each person counts once per step, however many times they did it" />
              <Funnel steps={overview?.funnel ?? []} />
            </section>

            <section>
              <SectionHeader title={`Output · ${rangeLabel}`} />
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <KPICard icon={<FileDown size={14} />} label="Certificates generated" value={fmt(volume.cert_count)} />
                <KPICard icon={<Mail size={14} />} label="Emails sent" value={fmt(emailsSent)} variant="success" />
                <KPICard icon={<Mail size={14} />} label="Emails failed" value={fmt(emailsFailed)} variant={emailsFailed ? 'danger' : 'default'} />
                <KPICard icon={<CheckCircle size={14} />} label="Email success rate"
                  value={emailsSent + emailsFailed ? `${pct(emailsSent, emailsSent + emailsFailed)}%` : '—'} />
              </div>
            </section>

            <p className="text-[11px] text-secondary flex items-center gap-1.5">
              <ExternalLink size={11} /> Google Analytics ({GA4_MEASUREMENT_ID}) usually shows more visitors, because ad blockers stop some of this site&apos;s own tracking.
              <a href="https://analytics.google.com" target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">Open GA4</a>
            </p>
          </>
        )}

        {/* ═══════════════ SOURCES ═══════════════ */}
        {tab === 'sources' && (
          <section className="rounded-xl border border-border p-4 sm:p-5">
            <SectionHeader title={`Where visitors came from · first visit ${rangeLabel}`}
              hint="Grouped by each visitor's first visit. Visitors from before source tracking started are not included."
              right={<Segmented<BreakdownDimension> value={dimension} onChange={setDimension} options={DIMENSIONS} />} />
            {breakdown.length === 0 ? <Empty>No source data for this period yet.</Empty> : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs min-w-[640px]">
                  <thead>
                    <tr className="text-left text-secondary border-b border-border">
                      <th className="py-2 pr-3 font-medium">{DIMENSIONS.find(d => d.value === dimension)?.label}</th>
                      <th className="py-2 px-2 font-medium text-right">Visitors</th>
                      <th className="py-2 px-2 font-medium text-right">Opened tool</th>
                      <th className="py-2 px-2 font-medium text-right">Generated</th>
                      <th className="py-2 px-2 font-medium text-right">Signed in</th>
                      <th className="py-2 px-2 font-medium text-right">Sent emails</th>
                      <th className="py-2 pl-2 font-medium text-right">Visit → send</th>
                    </tr>
                  </thead>
                  <tbody>
                    {breakdown.map(r => (
                      <tr key={r.label} className="border-b border-border/50 hover:bg-muted/40">
                        <td className="py-2 pr-3 text-foreground font-medium truncate max-w-[240px]">
                          {dimension === 'country' && r.label !== '(not set)' ? `${countryName(r.label)} (${r.label})` : r.label}
                        </td>
                        <td className="py-2 px-2 text-right tabular-nums font-semibold">{fmt(r.visitors)}</td>
                        {(['tool', 'generated', 'signed_in', 'sent'] as const).map(k => (
                          <td key={k} className="py-2 px-2 text-right tabular-nums">
                            {fmt(r[k])} <span className="text-secondary">({pct(r[k], r.visitors)}%)</span>
                          </td>
                        ))}
                        <td className="py-2 pl-2 text-right tabular-nums font-semibold text-accent">{pct(r.sent, r.visitors)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="text-[11px] text-secondary mt-4 flex items-center gap-1.5">
              <Compass size={11} /> Tip: tag links you share with <code className="bg-muted px-1 rounded">?utm_source=linkedin&amp;utm_campaign=launch</code> to see them as their own rows.
            </p>
          </section>
        )}

        {/* ═══════════════ PEOPLE ═══════════════ */}
        {tab === 'people' && (
          <section className="rounded-xl border border-border p-4 sm:p-5">
            <div className="flex flex-col sm:flex-row sm:items-center gap-3 mb-4">
              <Segmented<PeopleView> value={peopleView} onChange={v => { setPeopleView(v); setOffset(0); }} options={[
                { value: 'users', label: 'Signed-in users' },
                { value: 'visitors', label: 'All visitors' },
              ]} />
              <div className="relative flex-1">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-secondary" />
                <input value={query} onChange={e => { setQuery(e.target.value); setOffset(0); }}
                  placeholder={peopleView === 'users' ? 'Search by email…' : 'Search email, source, campaign, country, page or visitor ID…'}
                  className="w-full pl-9 pr-3 py-2 rounded-lg border border-border bg-background text-sm outline-none focus:ring-2 focus:ring-accent" />
              </div>
            </div>
            <p className="text-[11px] text-secondary mb-3">
              {peopleView === 'users'
                ? 'People who clicked “Sign in with Google”. Click a row for their full timeline. Rows showing “User …” were recorded before emails were saved: type their full email in the search to match them.'
                : 'Every browser seen since source tracking started, signed in or not. Click a row for the timeline.'}
            </p>

            {peopleView === 'users' && (
              !users || users.users.length === 0 ? <Empty>{debouncedQuery ? 'No signed-in user matches that search.' : 'No signed-in users yet.'}</Empty> : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs min-w-[760px]">
                    <thead>
                      <tr className="text-left text-secondary border-b border-border">
                        <th className="py-2 pr-3 font-medium">Email</th>
                        <th className="py-2 px-2 font-medium">Came from</th>
                        <th className="py-2 px-2 font-medium">Country</th>
                        <th className="py-2 px-2 font-medium text-right">Certificates</th>
                        <th className="py-2 px-2 font-medium text-right">Emails sent</th>
                        <th className="py-2 px-2 font-medium text-right">Failed</th>
                        <th className="py-2 px-2 font-medium">First seen</th>
                        <th className="py-2 pl-2 font-medium">Last active</th>
                      </tr>
                    </thead>
                    <tbody>
                      {users.users.map(u => (
                        <tr key={u.user_id} onClick={() => setWho({ userId: u.user_id })}
                          className="border-b border-border/50 hover:bg-muted/40 cursor-pointer">
                          <td className="py-2 pr-3 font-medium text-foreground">
                            {u.user_email ?? <span className="text-secondary font-normal">User {u.user_id} · email not recorded</span>}
                          </td>
                          <td className="py-2 px-2"><SourceCell a={u} /></td>
                          <td className="py-2 px-2">{countryName(u.country)}</td>
                          <td className="py-2 px-2 text-right tabular-nums">{fmt(u.certificates)}</td>
                          <td className="py-2 px-2 text-right tabular-nums text-emerald-700">{fmt(u.emails_sent)}</td>
                          <td className={`py-2 px-2 text-right tabular-nums ${u.emails_failed ? 'text-red-600' : 'text-secondary'}`}>{fmt(u.emails_failed)}</td>
                          <td className="py-2 px-2 text-secondary" title={dateTime(u.first_seen)}>{relTime(u.first_seen)}</td>
                          <td className="py-2 pl-2 text-secondary" title={dateTime(u.last_active)}>{relTime(u.last_active)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <Pager offset={offset} total={users.total} onChange={setOffset} />
                </div>
              )
            )}

            {peopleView === 'visitors' && (
              !visitors || visitors.visitors.length === 0 ? <Empty>{debouncedQuery ? 'No visitor matches that search.' : 'No visitors tracked yet.'}</Empty> : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs min-w-[760px]">
                    <thead>
                      <tr className="text-left text-secondary border-b border-border">
                        <th className="py-2 pr-3 font-medium">Visitor</th>
                        <th className="py-2 px-2 font-medium">Came from</th>
                        <th className="py-2 px-2 font-medium">Landing page</th>
                        <th className="py-2 px-2 font-medium">Country</th>
                        <th className="py-2 px-2 font-medium">Got as far as</th>
                        <th className="py-2 px-2 font-medium">First seen</th>
                        <th className="py-2 pl-2 font-medium">Last seen</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visitors.visitors.map(v => {
                        const stage = stageOf(v);
                        return (
                          <tr key={v.visitor_id} onClick={() => setWho({ visitorId: v.visitor_id })}
                            className="border-b border-border/50 hover:bg-muted/40 cursor-pointer">
                            <td className="py-2 pr-3 font-medium text-foreground">
                              {v.user_email ?? <span className="text-secondary font-normal">Anonymous · {v.visitor_id.slice(0, 8)}</span>}
                            </td>
                            <td className="py-2 px-2"><SourceCell a={v} /></td>
                            <td className="py-2 px-2 text-secondary truncate max-w-[160px]">{v.landing_path ?? '—'}</td>
                            <td className="py-2 px-2">{countryName(v.country)}</td>
                            <td className="py-2 px-2"><span className={`px-2 py-0.5 rounded-full text-[10px] font-medium ${stage.tone}`}>{stage.label}</span></td>
                            <td className="py-2 px-2 text-secondary" title={dateTime(v.first_seen)}>{relTime(v.first_seen)}</td>
                            <td className="py-2 pl-2 text-secondary" title={dateTime(v.last_seen)}>{relTime(v.last_seen)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  <Pager offset={offset} total={visitors.total} onChange={setOffset} />
                </div>
              )
            )}
          </section>
        )}

        {/* ═══════════════ HEALTH ═══════════════ */}
        {tab === 'health' && (
          <section className="grid sm:grid-cols-2 gap-4">
            <div className="rounded-xl border border-border p-5 space-y-3 text-sm">
              <p className="font-semibold flex items-center gap-2"><Database size={16} className="text-accent" /> Analytics database</p>
              {!health ? <p className="text-xs text-secondary">Loading…</p> : (
                <>
                  <div className="flex justify-between"><span className="text-secondary">Status</span><Badge ok={health.db_available} label={health.db_available ? 'Connected' : 'Unavailable'} /></div>
                  <div className="flex justify-between"><span className="text-secondary">Backend</span><span>{health.backend}</span></div>
                  <div className="flex justify-between"><span className="text-secondary">Events stored</span><span className="tabular-nums">{fmt(health.total_events)}</span></div>
                  <div className="flex justify-between"><span className="text-secondary">Analytics module</span><Badge ok={health.analytics_module_ready} label={health.analytics_module_ready ? 'Ready' : 'Not loaded'} /></div>
                </>
              )}
            </div>
            <div className="rounded-xl border border-border p-5 space-y-3 text-sm">
              <p className="font-semibold flex items-center gap-2"><Shield size={16} className="text-accent" /> Admin access</p>
              {health && (
                <div className="flex justify-between"><span className="text-secondary">Password set (ADMIN_PASSWORD_HASH)</span><Badge ok={health.password_configured} label={health.password_configured ? 'Yes' : 'No'} /></div>
              )}
              <p className="text-xs text-secondary">Sessions last 8 hours. Five wrong passwords lock sign-in for 15 minutes.</p>
            </div>
          </section>
        )}
      </main>

      {who && <JourneyPanel key={who.userId ?? who.visitorId} who={who} onClose={() => setWho(null)} />}
    </div>
  );
}
