import type { HowdunnitApi } from '../preload/index';

declare global {
  interface Window {
    howdunnit: HowdunnitApi;
  }
}

export {};
