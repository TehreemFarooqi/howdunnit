// The words of the three meeting switches. The before-you-start screen and Settings, Meetings show the same switches, so they say the same things.

// The explanation is in the tooltip only: no help line under the switch.

export const MICROPHONE_SWITCH = {
  label: 'Listen to my microphone in meetings',
  tip: 'Your voice is turned into text too, shown as You.',
} as const;

export const AUTO_ANSWER_SWITCH = {
  label: 'Answer questions without being asked',
  tip: 'Questions are answered as they are asked, with no key press.',
} as const;

export const SCREEN_SHARE_SWITCH = {
  label: 'Hide the meeting bar from screen shares',
  tip: 'Leaves the bar out of most screen shares.',
} as const;

export const SCREEN_SHARE_PARTIAL = 'Some screen-share apps still capture the meeting bar.';

/** Linux does not offer the switch. The sentence names no control. */
export const SCREEN_SHARE_UNAVAILABLE = 'Hiding the meeting bar from screen shares is not available on this system.';
