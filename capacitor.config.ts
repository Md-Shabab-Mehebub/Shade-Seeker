import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.shabab.shadeseeker',
  appName: 'Shade Seeker',
  webDir: 'dist',
  server: {
    // Loads the live Shade Seeker PWA (including /api/canopy-grid & /api/lidar-grid)
    url: 'https://shade-seeker.vercel.app',
    cleartext: false,
  },
  android: {
    allowMixedContent: false,
  },
};

export default config;
