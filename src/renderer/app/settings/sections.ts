import type { SettingsSectionId } from '../../../shared/types';

/** The sections of the Settings view, in the order they are listed down the left. */
export const SETTINGS_SECTIONS: { id: SettingsSectionId; label: string }[] = [
  { id: 'answers', label: 'Answers' },
  { id: 'transcription', label: 'Transcription' },
  { id: 'meetings', label: 'Meetings' },
  { id: 'meeting-bar', label: 'Meeting bar' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'shortcuts', label: 'Shortcuts' },
  { id: 'about', label: 'About' },
];

/**
 * The sections shown now. During a meeting only what takes effect in it can change, so only the Meeting bar section is shown (the bar's
 * look and automatic answers); main refuses any other change then too (T26).
 */
export function settingsSectionsFor(inMeeting: boolean): { id: SettingsSectionId; label: string }[] {
  return inMeeting ? SETTINGS_SECTIONS.filter((s) => s.id === 'meeting-bar') : SETTINGS_SECTIONS;
}
