// The pages of the Howdunnit website the app can open in the person's browser. A page is named by one of these words and nothing else;
// main builds the address from the account server's origin, so no address crosses the window boundary in either direction.

export const WEB_PAGES = ['pricing', 'account', 'privacy'] as const;
export type WebPage = (typeof WEB_PAGES)[number];
