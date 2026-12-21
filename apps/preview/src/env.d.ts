/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_OFFLINE_FIXTURE?: string;
  readonly VITE_MODEL?: string;
  readonly VITE_STAR_REVIEW?: string;
  readonly VITE_AIRSPACE?: string;
  readonly AV_API_BASE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
