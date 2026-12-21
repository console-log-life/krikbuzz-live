import type { Metadata, Viewport } from 'next';
import './globals.css';
import { AuthProvider } from '@/lib/auth';
import { SiteHeader } from '@/components/SiteHeader';

export const metadata: Metadata = {
  title: 'Krikbuzz Live',
  description: 'A real-time cricket match centre: ball-by-ball feed, predictions, chat and stats.',
  manifest: '/manifest.webmanifest',
  appleWebApp: { capable: true, title: 'Krikbuzz Live', statusBarStyle: 'black-translucent' },
  icons: { icon: '/icon.svg', apple: '/icon.svg' },
};

export const viewport: Viewport = {
  themeColor: '#0d2419',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <AuthProvider>
          <a
            href="#main"
            className="sr-only-live focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded focus:bg-pitch-500 focus:px-3 focus:py-2"
          >
            Skip to main content
          </a>
          <SiteHeader />
          <main id="main" className="mx-auto w-full max-w-5xl px-3 pb-20 pt-4 sm:px-5">
            {children}
          </main>
        </AuthProvider>
      </body>
    </html>
  );
}
