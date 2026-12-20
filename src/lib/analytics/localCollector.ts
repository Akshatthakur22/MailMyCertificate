/**
 * Local Analytics Collector v2
 * 
 * Records event counts, session data, device info, and traffic sources
 * per day in localStorage for the admin dashboard.
 * 
 * GA4 remains the source of truth for multi-user production data.
 * This gives the admin page immediate visibility without GA4 API access.
 */

const STORE_KEY = 'mmc_admin_analytics';
const ACTIVITY_KEY = 'mmc_admin_activity';
const MAX_DAYS = 90;
const MAX_ACTIVITY = 200;

// ═══════════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════════

export interface DailyMetrics {
  date: string;
  page_views: number;
  unique_visitors: number;
  tool_opens: number;
  templates_uploaded: number;
  csv_imports: number;
  generations_started: number;
  certificates_generated: number;
  total_certificates_count: number;
  zip_downloads: number;
  gmail_connects: number;
  emails_sent: number;
  github_clicks: number;
  returning_users: number;
  // Enhanced metrics
  hourly_views: number[]; // 24 slots
  devices: Record<string, number>; // mobile/desktop/tablet
  browsers: Record<string, number>;
  os: Record<string, number>;
  referrers: Record<string, number>;
  countries: Record<string, number>;
}

export interface ActivityEntry {
  ts: number;
  event: string;
  meta?: string;
}

export interface SessionInfo {
  visitor_id: string;
  started: number;
  last_activity: number;
  page_count: number;
  device: string;
  browser: string;
  os: string;
  referrer: string;
}

// ═══════════════════════════════════════════════════════════════════════════════
// DEVICE DETECTION (lightweight, no library)
// ═══════════════════════════════════════════════════════════════════════════════

function detectDevice(): { device: string; browser: string; os: string } {
  if (typeof navigator === 'undefined') return { device: 'unknown', browser: 'unknown', os: 'unknown' };
  const ua = navigator.userAgent;

  // Device
  let device = 'desktop';
  if (/Mobi|Android/i.test(ua)) device = 'mobile';
  else if (/Tablet|iPad/i.test(ua)) device = 'tablet';

  // Browser
  let browser = 'other';
  if (ua.includes('Chrome') && !ua.includes('Edge')) browser = 'Chrome';
  else if (ua.includes('Safari') && !ua.includes('Chrome')) browser = 'Safari';
  else if (ua.includes('Firefox')) browser = 'Firefox';
  else if (ua.includes('Edge')) browser = 'Edge';

  // OS
  let os = 'other';
  if (ua.includes('Windows')) os = 'Windows';
  else if (ua.includes('Mac OS')) os = 'macOS';
  else if (ua.includes('Linux') && !ua.includes('Android')) os = 'Linux';
  else if (ua.includes('Android')) os = 'Android';
  else if (ua.includes('iPhone') || ua.includes('iPad')) os = 'iOS';

  return { device, browser, os };
}

function getTrafficSource(): string {
  if (typeof document === 'undefined') return 'direct';
  const ref = document.referrer;
  if (!ref) return 'direct';
  try {
    const hostname = new URL(ref).hostname;
    if (hostname.includes('google')) return 'google';
    if (hostname.includes('bing')) return 'bing';
    if (hostname.includes('twitter') || hostname.includes('x.com')) return 'twitter';
    if (hostname.includes('linkedin')) return 'linkedin';
    if (hostname.includes('github')) return 'github';
    if (hostname.includes('facebook')) return 'facebook';
    if (hostname.includes('reddit')) return 'reddit';
    return hostname;
  } catch {
    return 'other';
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// STORAGE HELPERS
// ═══════════════════════════════════════════════════════════════════════════════

function getToday(): string {
  return new Date().toISOString().split('T')[0];
}

function getCurrentHour(): number {
  return new Date().getHours();
}

export function loadStore(): DailyMetrics[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

function saveStore(data: DailyMetrics[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(data.slice(-MAX_DAYS)));
  } catch { /* ignore */ }
}

export function loadActivity(): ActivityEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(ACTIVITY_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

function saveActivity(entries: ActivityEntry[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(ACTIVITY_KEY, JSON.stringify(entries.slice(-MAX_ACTIVITY)));
  } catch { /* ignore */ }
}

function emptyMetrics(date: string): DailyMetrics {
  return {
    date,
    page_views: 0,
    unique_visitors: 0,
    tool_opens: 0,
    templates_uploaded: 0,
    csv_imports: 0,
    generations_started: 0,
    certificates_generated: 0,
    total_certificates_count: 0,
    zip_downloads: 0,
    gmail_connects: 0,
    emails_sent: 0,
    github_clicks: 0,
    returning_users: 0,
    hourly_views: new Array(24).fill(0),
    devices: {},
    browsers: {},
    os: {},
    referrers: {},
    countries: {},
  };
}

function getOrCreateToday(data: DailyMetrics[]): { metrics: DailyMetrics; index: number } {
  const today = getToday();
  const index = data.findIndex(d => d.date === today);
  if (index >= 0) return { metrics: data[index], index };
  const fresh = emptyMetrics(today);
  data.push(fresh);
  return { metrics: fresh, index: data.length - 1 };
}

function increment(record: Record<string, number>, key: string): void {
  record[key] = (record[key] || 0) + 1;
}

// Track unique visitors per day
const DAILY_VISITOR_KEY = 'mmc_daily_visitor_tracked';
function isNewVisitorToday(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const stored = localStorage.getItem(DAILY_VISITOR_KEY);
    const today = getToday();
    if (stored === today) return false;
    localStorage.setItem(DAILY_VISITOR_KEY, today);
    return true;
  } catch { return false; }
}

// ═══════════════════════════════════════════════════════════════════════════════
// PUBLIC API
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Record an analytics event to the local store.
 * Called from pushToDataLayer for every event.
 */
export function recordEventLocally(eventName: string, params?: Record<string, unknown>): void {
  if (typeof window === 'undefined') return;

  const data = loadStore();
  const { metrics, index } = getOrCreateToday(data);
  const hour = getCurrentHour();
  const { device, browser, os } = detectDevice();
  const referrer = getTrafficSource();

  // Always record device/browser/os/referrer on page views
  if (eventName === 'landing_page_viewed' || eventName === 'virtual_page_view' || eventName === 'page_view') {
    metrics.page_views += 1;
    if (!metrics.hourly_views) metrics.hourly_views = new Array(24).fill(0);
    metrics.hourly_views[hour] = (metrics.hourly_views[hour] || 0) + 1;
    increment(metrics.devices || (metrics.devices = {}), device);
    increment(metrics.browsers || (metrics.browsers = {}), browser);
    increment(metrics.os || (metrics.os = {}), os);
    increment(metrics.referrers || (metrics.referrers = {}), referrer);

    if (isNewVisitorToday()) {
      metrics.unique_visitors += 1;
    }
  }

  // Event-specific counters
  switch (eventName) {
    case 'sign_up_started':
      metrics.tool_opens += 1;
      break;
    case 'template_selected':
      metrics.templates_uploaded += 1;
      break;
    case 'csv_uploaded':
      metrics.csv_imports += 1;
      break;
    case 'certificate_generation_started':
      metrics.generations_started += 1;
      break;
    case 'certificate_generated':
      metrics.certificates_generated += 1;
      if (params && typeof params.certificates_count === 'number') {
        metrics.total_certificates_count += params.certificates_count;
      }
      break;
    case 'certificate_downloaded':
      metrics.zip_downloads += 1;
      break;
    case 'login_completed':
      metrics.gmail_connects += 1;
      break;
    case 'certificate_emailed':
      metrics.emails_sent += 1;
      break;
    case 'github_repo_clicked':
      metrics.github_clicks += 1;
      break;
    case 'returning_dashboard_visit':
      metrics.returning_users += 1;
      break;
    case 'landing_page_viewed':
    case 'virtual_page_view':
    case 'page_view':
      // Already handled above
      break;
    default:
      break;
  }

  data[index] = metrics;
  saveStore(data);

  // Record to activity log (last 200 events)
  const activity = loadActivity();
  activity.push({
    ts: Date.now(),
    event: eventName,
    meta: params ? summarizeParams(params) : undefined,
  });
  saveActivity(activity);
}

function summarizeParams(params: Record<string, unknown>): string | undefined {
  const interesting = Object.entries(params)
    .filter(([k]) => !['visitor_id', 'user_plan', 'page_path', 'page_title', 'page_location'].includes(k))
    .map(([k, v]) => `${k}=${v}`)
    .join(', ');
  return interesting || undefined;
}
