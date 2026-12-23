import type { Metadata } from 'next';
import { AdminServiceWorker } from '@/components/admin/AdminServiceWorker';

export const metadata: Metadata = {
  // `absolute` prevents the root layout template appending the brand a second time.
  title: { absolute: 'Admin Dashboard | MailMyCertificate' },
  robots: { index: false, follow: false },
  manifest: '/admin/manifest.json',
  other: {
    'apple-mobile-web-app-capable': 'yes',
    'apple-mobile-web-app-status-bar-style': 'default',
    'apple-mobile-web-app-title': 'MMC Admin',
  },
};

/**
 * Admin layout — overrides the global manifest with admin-scoped PWA.
 * start_url: /admin, scope: /admin — so the installed app is a standalone admin tool.
 */
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <AdminServiceWorker />
      {children}
    </>
  );
}
