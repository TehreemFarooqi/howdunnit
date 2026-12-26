// The words of the three meeting switches. The before-you-start screen and Settings, Meetings show the same switches, so they say the same things.

// The explanation is in the tooltip only: no help line under the switch.

export const MICROPHONE_SWITCH = {
  label: 'Listen to my microphone in meetings',
  tip: 'On: your voice is transcribed too, shown as You. Off: PC audio only. The meeting bar can switch it during a meeting.',
} as const;

/** The microphone switch's explanation. macOS names Mac audio. */
export function microphoneTip(platform: string): string {
  if (platform === 'darwin')
    return 'On: your voice is transcribed too, shown as You. Off: Mac audio only. The meeting bar can switch it during a meeting.';
  return MICROPHONE_SWITCH.tip;
}

export const AUTO_ANSWER_SWITCH = {
  label: 'Answer questions without being asked',
  tip: 'Questions in meetings are detected and answered automatically, without a key press.',
} as const;

export const SCREEN_SHARE_SWITCH = {
  label: 'Hide the meeting bar from screen shares',
  tip: 'On: screen-share apps that follow the Windows setting leave the bar out. Off: people you share your screen with see the bar.',
} as const;

/** The screen-share switch's explanation. macOS does not name Windows capture exclusion. */
export function screenShareTip(platform: string): string {
  if (platform === 'darwin')
    return 'On: the bar is left out of most screen shares. Off: people you share your screen with see the bar.';
  return SCREEN_SHARE_SWITCH.tip;
}
export const SCREEN_SHARE_PARTIAL = 'Some screen-share apps still capture the meeting bar.';

/** Linux does not offer the switch. The sentence names no control. */
export const SCREEN_SHARE_UNAVAILABLE = 'Hiding the meeting bar from screen shares is not available on this system.';
