import type { Metadata } from 'next';
import '@xterm/xterm/css/xterm.css';
import './globals.css';
import { THEME_INIT_SCRIPT } from '@/lib/themeInit';

export const metadata: Metadata = {
  title: 'Crew',
  description: 'A workspace for a team of Claude Code agents',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="antialiased overflow-hidden">{children}</body>
    </html>
  );
}
