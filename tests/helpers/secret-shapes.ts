// Credential-shaped values built from pieces: no literal here looks like a credential to a scanner, and each is a shape
// that redactPatterns leaves alone and only the secretlint pass redacts.
export const SECRET_SHAPES = {
  slackWebhook: ['https://hooks.slack.com/services/', 'T0123ABCD', '/B0123ABCD/', 'a1b2c3d4e5f6a7b8c9d0e1f2'].join(''),
  slackToken: ['xoxb-', '123456789012', '-', '123456789012', '-', 'abcdefghijklmnopqrstuvwx'].join(''),
  npmToken: ['npm_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join(''),
  sendgridKey: ['SG.', 'abcdefghijklmnopqrstuv', '.', 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG'].join(''),
};
