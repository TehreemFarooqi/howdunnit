import { parseOptions, realDeps, runAudioTestPage } from './page';

// The audio test's hidden window. It renders nothing: it opens the audio, measures it and reports levels to main.
void runAudioTestPage(parseOptions(window.location.hash), realDeps());
