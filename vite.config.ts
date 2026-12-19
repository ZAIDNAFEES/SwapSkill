import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(({ mode }) => {
  const isProduction = mode === 'production';
  return {
    plugins: [react(), tailwindcss()],
    ...(isProduction
      ? {
          esbuild: {
            pure: ['console.log', 'console.debug'],
            drop: ['debugger'] as ('debugger' | 'console')[],
          },
        }
      : {}),
    optimizeDeps: {
      include: [
        "react",
        "react/jsx-runtime",
        "react/jsx-dev-runtime",
        "react-dom",
        "react-dom/client",
        "lucide-react",
        "motion/react",
        "firebase/app",
        "firebase/app-check",
        "firebase/auth",
        "firebase/firestore",
        "firebase/database",
        "firebase/storage",
        "firebase/messaging",
        "mediasoup-client",
        "recordrtc",
        "react-easy-crop",
        "jspdf",
        "@capacitor/core",
        "@capacitor/app",
        "@capacitor/camera",
        "@capacitor/haptics",
        "@capacitor/keyboard",
        "@capacitor/local-notifications",
        "@capacitor/network",
        "@capacitor/push-notifications",
        "@capacitor/status-bar",
        "@capgo/capacitor-social-login",
      ],
    },
    build: {
      sourcemap: false,
      reportCompressedSize: false,
      chunkSizeWarningLimit: 1200,
      rollupOptions: {
        maxParallelFileOps: 2,
        output: {
          manualChunks(id) {
            if (!id.includes('node_modules')) return;
            if (id.includes('/react/') || id.includes('/react-dom/') || id.includes('/scheduler/')) {
              return 'vendor-react';
            }
            if (id.includes('/@firebase/') || id.includes('/firebase/')) {
              return 'vendor-firebase';
            }
            if (id.includes('/lucide-react/')) {
              return 'vendor-icons';
            }
            if (id.includes('/motion/') || id.includes('/framer-motion/') || id.includes('/motion-dom/')) {
              return 'vendor-motion';
            }
          },
        },
      },
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
