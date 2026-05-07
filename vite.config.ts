import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import type {ProxyOptions} from 'vite';
import {defineConfig, loadEnv} from 'vite';

const N8N_PROXY_PATH = '/n8n-strategy-webhook';

/**
 * Dev-only proxy: browser → same-origin path → n8n (avoids CORS on direct cloud calls).
 */
function n8nStrategyProxy(webhookUrl: string): Record<string, ProxyOptions> | undefined {
  const trimmed = webhookUrl.trim();
  if (!trimmed) return undefined;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
    const target = `${u.protocol}//${u.host}`;
    const forwardPath = `${u.pathname}${u.search}`;
    return {
      [N8N_PROXY_PATH]: {
        target,
        changeOrigin: true,
        secure: true,
        rewrite: () => forwardPath,
      },
    };
  } catch {
    return undefined;
  }
}

export default defineConfig(({mode}) => {
  const env = loadEnv(mode, '.', '');
  const n8nProxy = n8nStrategyProxy(env.VITE_N8N_WEBHOOK_URL ?? '');
  return {
    plugins: [react(), tailwindcss()],
    optimizeDeps: {
      exclude: ['@google/genai'],
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
        'node-fetch': path.resolve(__dirname, './src/lib/blank.ts'),
        'cross-fetch': path.resolve(__dirname, './src/lib/blank.ts'),
        'isomorphic-fetch': path.resolve(__dirname, './src/lib/blank.ts'),
        'whatwg-fetch': path.resolve(__dirname, './src/lib/blank.ts'),
        'fetch': path.resolve(__dirname, './src/lib/blank.ts'),
      },
    },
    server: {
      // Fixed port so the URL does not jump (e.g. 3000 → 3001) when another app uses 3000.
      // If startup fails with "Port already in use", close the other dev server or process on this port.
      port: 3000,
      strictPort: false,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      proxy: {
        '/api': {
          target: 'http://localhost:3002',
          changeOrigin: true,
        },
        ...n8nProxy,
      },
    },
  };
});
