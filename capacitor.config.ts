import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.fairshare.tracker',
  appName: 'FairShare',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
};

export default config;
