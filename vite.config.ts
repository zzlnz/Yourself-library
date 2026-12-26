import { defineConfig } from 'vitest/config';
import { loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
import {
  LOCAL_SERVICE_HOST,
  LOCAL_SERVICE_PORT,
} from './src/lib/utils/serviceAddress';

const srcDir = decodeURIComponent(new URL('./src', import.meta.url).pathname)
  .replace(/^\/([A-Za-z]:\/)/, '$1')
  .replace(/\/$/, '');

const standardServer = {
  host: LOCAL_SERVICE_HOST,
  port: LOCAL_SERVICE_PORT,
  strictPort: true,
};

/** 规范化部署子路径：'lexiscope'、'/lexiscope'、'/lexiscope/' → '/lexiscope/'；未配置时回退 '/' */
function normalizeBasePath(raw: string | undefined): string {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed === '/') return '/';
  return `/${trimmed.replace(/^\/+|\/+$/g, '')}/`;
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', 'VITE_');

  return {
    // GitHub Pages 项目站点部署在 /<repo>/ 子路径下，由构建时环境变量 VITE_BASE_PATH 注入
    base: normalizeBasePath(env.VITE_BASE_PATH),
    resolve: {
      alias: {
        '@': srcDir,
      },
    },
    server: standardServer,
    preview: standardServer,
    // 自定义 PDF worker 使用顶层 await（先补 polyfill 再加载 pdf.worker），需要 ES2022 产物与 ES module worker
    build: {
      target: 'es2022',
    },
    worker: {
      format: 'es',
    },
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['icon.svg'],
        manifest: {
          name: 'LexiScope 科读镜',
          short_name: 'LexiScope',
          description: '个人英文科普可理解输入（i+1）听读决策与复利记录看板',
          theme_color: '#FAF8F4',
          background_color: '#FAF8F4',
          display: 'standalone',
          orientation: 'portrait-primary',
          lang: 'zh-CN',
          icons: [
            {
              src: 'icon.svg',
              sizes: 'any',
              type: 'image/svg+xml',
              purpose: 'any maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        },
      }),
    ],
    test: {
      environment: 'node',
      globals: true,
    },
  };
});
