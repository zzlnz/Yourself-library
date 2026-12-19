/// <reference types="vite/client" />

declare module 'pdfjs-dist/build/pdf.worker.mjs';

interface ImportMetaEnv {
  readonly VITE_SYNC_API_BASE_URL?: string;
  readonly VITE_LIBRARY_BASE_URL?: string;
  readonly VITE_BASE_PATH?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
