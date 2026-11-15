import type { NextConfig } from 'next';

// Static export: Electron loads the built files from inside the app (app://crew/),
// and in development it loads the Next.js dev server instead. There are no API
// routes; the UI talks to the Crew Hub (Express) directly.
const config: NextConfig = {
  output: 'export',
  images: { unoptimized: true },
  trailingSlash: true,
  transpilePackages: ['@crew/shared'],
  devIndicators: false,
  agentRules: false,
};

export default config;
