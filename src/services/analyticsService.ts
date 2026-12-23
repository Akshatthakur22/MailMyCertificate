/**
 * analyticsService.ts
 * ───────────────────────────────────────────────────────────────────────────
 * Central bridge between the browser and the backend analytics store.
 *
 * Design goals:
 *  - NEVER throws or blocks the calling code — analytics must not break the app
 *  - Batches rapid events with a 200ms debounce to avoid flooding /api/analytics/event
 *  - Attaches visitor_id and analytics_session_id to every call
 *  - Also attaches the same IDs as request headers on email sends (X-Analytics-*)
 *  - Provides a thin typed wrapper around the /api/admin/* endpoints
 */

import { getVisitorId } from '@/lib/analytics/visitor';

// ─── Stable analytics session ID ──────────────────────────────────────────────
// Different from the product session (IndexedDB). This is a lightweight ID
// that groups all browser events in one tab session. Persists across SPA navigations
// but resets on true page reload / new tab.
const _analyticsSessionId: string = (() => {
  try {
    const key = 'mmc_asid';
    let id = sessionStorage.getItem(key);
    if (!id) {
      id = crypto.randomUUID ? crypto.randomUUID() : `as_${Date.now()}_${Math.random().toString(36).slice(2)}`;
      sessionStorage.setItem(key, id);
    }
    return id;
  } catch {
    return `as_${Date.now()}`;
  }
})();

export function getAnalyticsSessionId(): string {
  return _analyticsSessionId;
}

// ─── Allowed frontend event names ─────────────────────────────────────────────
export type FrontendEventName =
  | 'page_viewed'
  | 'tool_opened'
  | 'template_selected'
  | 'csv_uploaded'
  | 'csv_import_failed'
  | 'certificate_generation_started'
  | 'certificate_generated'
  | 'certificate_generation_failed'
  | 'certificate_downloaded'
  | 'field_editor_opened'
  | 'email_batch_started'
  | 'email_send_completed'
  | 'returning_user';

// ─── Event queue / debounce ────────────────────────────────────────────────────
interface QueuedEvent {
  event_name: FrontendEventName;
  meta?: Record<string, unknown>;
}

let _queue: QueuedEvent[] = [];
let _flushTimer: ReturnType<typeof setTimeout> | null = null;

function _scheduleFlush() {
  if (_flushTimer) return;
  _flushTimer = setTimeout(_flush, 200);
}

let _backendOffline = false;
let _lastOfflineCheck = 0;
const OFFLINE_RETRY_INTERVAL_MS = 60000;

async function _flush() {
  _flushTimer = null;
  if (_queue.length === 0) return;

  if (_backendOffline && Date.now() - _lastOfflineCheck < OFFLINE_RETRY_INTERVAL_MS) {
    _queue = [];
    return;
  }

  const batch = _queue.splice(0);
  const visitorId = getVisitorId();

  for (const item of batch) {
    try {
      const res = await fetch('/api/analytics/event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          event_name: item.event_name,
          visitor_id: visitorId,
          session_id: _analyticsSessionId,
          meta: item.meta ?? {},
        }),
      });
      if (res.ok) {
        _backendOffline = false;
      } else {
        _backendOffline = true;
        _lastOfflineCheck = Date.now();
      }
    } catch {
      _backendOffline = true;
      _lastOfflineCheck = Date.now();
    }
  }
}

// ─── Public tracking API ───────────────────────────────────────────────────────

/**
 * Record an analytics event to the backend.
 * Fire-and-forget — never awaited by callers.
 */
export function trackBackendEvent(
  event_name: FrontendEventName,
  meta?: Record<string, unknown>,
): void {
  if (typeof window === 'undefined') return;
  _queue.push({ event_name, meta });
  _scheduleFlush();
}

/**
 * Where this visit came from: the page path, the referring site's hostname
 * (never the full referrer URL) and any UTM tags. The backend keeps only the
 * first touch per visitor, so later visits never overwrite the original source.
 */
function getPageAttribution(path?: string): Record<string, string> {
  const meta: Record<string, string> = {};
  try {
    meta.path = path ?? window.location.pathname;
    if (document.referrer) {
      const host = new URL(document.referrer).hostname;
      if (host && host !== window.location.hostname) meta.referrer_host = host;
    }
    const params = new URLSearchParams(window.location.search);
    for (const key of ['utm_source', 'utm_medium', 'utm_campaign']) {
      const value = params.get(key);
      if (value) meta[key] = value.slice(0, 100);
    }
  } catch {
    // Attribution is best-effort and must never break the page
  }
  return meta;
}

/**
 * Track a page view + unique visitor in one call.
 * Called from AnalyticsProvider on every route change.
 */
export function trackPageView(path?: string): void {
  trackBackendEvent('page_viewed', getPageAttribution(path));
}

// ─── Email send headers (attach to every /api/send-email request) ──────────────
/**
 * Returns the two analytics headers the backend needs to attribute
 * email events to the right visitor/session.
 */
export function getAnalyticsHeaders(): Record<string, string> {
  const visitorId = getVisitorId();
  const headers: Record<string, string> = {
    'X-Analytics-Session-Id': _analyticsSessionId,
  };
  if (visitorId) {
    headers['X-Analytics-Visitor-Id'] = visitorId;
  }
  return headers;
}

// ─── OAuth login URL helpers ───────────────────────────────────────────────────
/**
 * Appends visitor_id and analytics_session_id to the OAuth login request
 * so the backend can record oauth_started against the right visitor.
 */
export function buildLoginUrl(baseUrl: string): string {
  const visitorId = getVisitorId();
  const params = new URLSearchParams();
  if (visitorId) params.set('visitor_id', visitorId);
  params.set('analytics_session_id', _analyticsSessionId);
  const sep = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${sep}${params.toString()}`;
}

// ─── Admin API client ──────────────────────────────────────────────────────────

export type AdminRange = 'today' | '7d' | '30d' | '90d' | 'all';
export type BreakdownDimension = 'source' | 'campaign' | 'landing' | 'country';

export interface AdminActiveUsers {
  db_available: boolean;
  today: number;
  last_7_days: number;
  last_30_days: number;
  all_time: number;
  new_today: number;
  new_7_days: number;
  new_30_days: number;
  signed_in_users: number;
}

export interface AdminFunnelStep {
  key: 'visited' | 'tool' | 'data' | 'generated' | 'signed_in' | 'sent';
  label: string;
  people: number;
}

export interface AdminOverview {
  range: AdminRange;
  active: AdminActiveUsers;
  funnel: AdminFunnelStep[];
  volume: Record<string, number>;
  db_available: boolean;
}

export interface AdminDailyActive {
  date: string;
  active: number;
  new: number;
  returning: number;
}

/** Funnel flags shared by breakdown rows and visitor rows (0/1 or counts). */
export interface AdminFunnelCounts {
  tool: number;
  data: number;
  generated: number;
  signed_in: number;
  sent: number;
}

export interface AdminBreakdownRow extends AdminFunnelCounts {
  label: string;
  visitors: number;
}

export interface AdminAttribution {
  source?: string | null;
  referrer_host?: string | null;
  utm_source?: string | null;
  utm_medium?: string | null;
  utm_campaign?: string | null;
  landing_path?: string | null;
  country?: string | null;
}

export interface AdminUser extends AdminAttribution {
  user_id: string;
  user_email: string | null;
  first_seen: number;
  last_active: number;
  certificates: number;
  emails_sent: number;
  emails_failed: number;
  devices: number;
}

export interface AdminVisitor extends AdminAttribution, AdminFunnelCounts {
  visitor_id: string;
  first_seen: number;
  last_seen: number;
  user_id: string | null;
  user_email: string | null;
}

export interface AdminJourneyEvent {
  ts: number;
  event_name: string;
  visitor_id: string | null;
  source: string;
  success: number;
  error_code: string | null;
  meta: Record<string, unknown>;
}

export interface AdminJourney {
  user_id?: string | null;
  user_email?: string | null;
  visitor_ids?: string[];
  attribution?: AdminAttribution;
  events: AdminJourneyEvent[];
}

export interface AdminHealth {
  db_available: boolean;
  backend: string;
  total_events?: number;
  analytics_module_ready: boolean;
  password_configured: boolean;
}

async function _adminFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw Object.assign(new Error(body.error ?? `HTTP ${res.status}`), { status: res.status, code: body.code });
  }
  return res.json();
}

export const adminApi = {
  /** Check if the browser has an active admin session. */
  async status(): Promise<{ authenticated: boolean; has_password_configured: boolean }> {
    return _adminFetch('/api/admin/auth/status');
  },

  /** Login with password. Returns { success: true } or throws. */
  async login(password: string): Promise<{ success: boolean }> {
    return _adminFetch('/api/admin/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
  },

  /** Logout the admin session. */
  async logout(): Promise<void> {
    await _adminFetch('/api/admin/auth/logout', { method: 'POST' });
  },

  /** Active users, people funnel and volume totals for a range. */
  async overview(range: AdminRange = '30d'): Promise<AdminOverview> {
    return _adminFetch(`/api/admin/overview?range=${range}`);
  },

  /** Distinct visitors per day, new vs returning. */
  async traffic(days: 7 | 30 | 90 = 30): Promise<{ days: number; data: AdminDailyActive[] }> {
    return _adminFetch(`/api/admin/traffic?days=${days}`);
  },

  /** Visitors grouped by source, campaign, landing page or country. */
  async breakdown(dimension: BreakdownDimension, range: AdminRange = '30d'): Promise<{ rows: AdminBreakdownRow[] }> {
    return _adminFetch(`/api/admin/breakdown?dimension=${dimension}&range=${range}`);
  },

  /** Signed-in users, searchable by email. */
  async users(q = '', limit = 50, offset = 0): Promise<{ users: AdminUser[]; total: number }> {
    const params = new URLSearchParams({ q, limit: String(limit), offset: String(offset) });
    return _adminFetch(`/api/admin/users?${params}`);
  },

  /** Every tracked browser, searchable by id, source, campaign, country, page or email. */
  async visitors(q = '', limit = 50, offset = 0): Promise<{ visitors: AdminVisitor[]; total: number }> {
    const params = new URLSearchParams({ q, limit: String(limit), offset: String(offset) });
    return _adminFetch(`/api/admin/visitors?${params}`);
  },

  /** Full timeline for one person. */
  async journey(who: { userId?: string; visitorId?: string }): Promise<AdminJourney> {
    const params = new URLSearchParams();
    if (who.userId) params.set('user_id', who.userId);
    if (who.visitorId) params.set('visitor_id', who.visitorId);
    return _adminFetch(`/api/admin/journey?${params}`);
  },

  /** Analytics system health. */
  async health(): Promise<AdminHealth> {
    return _adminFetch('/api/admin/health');
  },
};


// ─── Unified tracking API ─────────────────────────────────────────────────────
/**
 * Track an analytics event to both the backend (via analytics API) and local fallback.
 * This is the unified entry point — call this instead of separate trackEvent + trackBackendEvent.
 * 
 * Usage:
 *   trackAnalyticsEvent('csv_uploaded', { row_count: 150, import_source: 'csv' })
 * 
 * Note: trackBackendEvent is still exported for cases where local tracking isn't needed.
 */
export function trackAnalyticsEvent(
  event_name: FrontendEventName,
  meta?: Record<string, unknown>,
  options?: { dedupeKey?: string; noLocalFallback?: boolean }
): void {
  if (typeof window === 'undefined') return;
  
  // Always send to backend (never breaks the app)
  trackBackendEvent(event_name, meta);
  
  // Also store in localStorage for local diagnostics (unless disabled)
  if (!options?.noLocalFallback) {
    try {
      // Dynamic require to avoid circular dependency
      const analyticsLib = require('@/lib/analytics');
      analyticsLib.trackEvent({ event: event_name, ...meta }, { dedupeKey: options?.dedupeKey });
    } catch {
      // Fail silently if local analytics unavailable
    }
  }
}
