// Settings: the stored shape, the window views and the helpers that go with them.

import type { EndpointsSettings } from '../provider-endpoints';

/** A project the user picked with the OS folder dialog. Written by main only. */
export interface ProjectEntry {
  /** 16 hex characters derived from the folder path. */
  id: string;
  name: string;
  path: string;
  /** The project's number with the Howdunnit account, made in the account build on first use: 32 hex digits. */
  accountProject?: string;
}

export interface Settings {
  llm: {
    /**
     * A provider id, kept as a string on purpose: a settings file can hold an id this build does not know, and the end-to-end build
     * selects its test double by id. Narrow it with `specOf` or `isProviderId` before using it as a table key.
     */
    provider: string;
    model: string;
    maxTokens: number;
    /** One entry per provider called at an address the user types, under its descriptor's settings key. */
    endpoints: EndpointsSettings;
  };
  stt: {
    provider: string;
  };
  overlay: {
    /** The alpha of the bar's background (and the answer card's, plus 0.10). Applied by the bar's page, not by the window. */
    opacity: number;
    fontSize: number;
  };
  hotkeys: {
    /** Collapses the meeting bar to its tile and shows it again. Registered only while a bar exists (see src/main/shortcuts.ts). */
    toggleVisibility: string;
    askNow: string;
  };
  transcript: {
    windowChars: number;
  };
  meeting: {
    /** Answer a question heard in a meeting without a key press, when it is about the project. */
    autoAnswer: boolean;
    /** Listen to the user as well as to the PC audio. Off: PC audio only. Read when a meeting starts. */
    microphone: boolean;
    /** The microphone a meeting starts with, by id and by the name it had; null is the default device. Written from the main window only; the bar reads it at a meeting's start. */
    micDevice: { id: string; label: string } | null;
    /**
     * Leave the meeting bar out of screen capture (Windows capture exclusion). Off: the bar shows in screen shares. Written from the main window
     * only and never told to the bar; a meeting takes the value from its agreement when its bar is made and keeps it for the bar's life (T12).
     */
    hideFromScreenShare: boolean;
  };
  /** Projects the user has added. Never writable from a renderer. */
  projects: ProjectEntry[];
  activeProjectId: string | null;
  /** First-run setup completed. */
  setupDone: boolean;
  appearance: {
    /** The settings page follows this; the overlay is always dark. */
    theme: ThemeSetting;
  };
}

export type ThemeSetting = 'dark' | 'light' | 'system';

/** 'meeting' is reached only from the card's Start meeting button; main can ask for 'home', 'ask' and 'settings' (see ShowViewRequest). */
export type AppView = 'setup' | 'home' | 'ask' | 'meeting' | 'settings';
export type SettingsSectionId =
  'answers' | 'transcription' | 'meetings' | 'meeting-bar' | 'appearance' | 'shortcuts' | 'about';
/** What main asks the main window to show. Never 'setup': first-run setup is decided by `setupDone`. */
export interface ShowViewRequest {
  view: 'home' | 'ask' | 'settings';
  section?: SettingsSectionId;
  focus?: 'stt-key';
}

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K];
};

export interface AppInfo {
  version: string;
  platform: string;
}
