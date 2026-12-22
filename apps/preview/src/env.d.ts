/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_OFFLINE_FIXTURE?: string;
  readonly VITE_MODEL?: string;
  readonly VITE_AIRSPACE?: string;
  readonly VITE_SATELLITE_TILES?: string;
  readonly VITE_SATELLITE_CREDIT?: string;
  readonly AV_API_BASE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
