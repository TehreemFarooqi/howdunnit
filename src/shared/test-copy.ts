// A test copy of the paid app, which scripts/store-package.mjs makes on request so CI can drive the packed app. Decided when
// the app is built, never at run time. Every other build, a release included, is not one.
declare const __HOWDUNNIT_TEST_COPY__: boolean;

export const TEST_COPY: boolean = typeof __HOWDUNNIT_TEST_COPY__ !== 'undefined' && __HOWDUNNIT_TEST_COPY__ === true;
