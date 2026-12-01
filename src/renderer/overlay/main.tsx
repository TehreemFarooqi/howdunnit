import { createRoot } from 'react-dom/client';
import '../common/design/index.css';
import './overlay.css';
import '../common/ask.css';
import { initTheme } from '../common/design/theme';
import { App } from './App';
import { openBar } from './controller';

initTheme({ fixedDark: true });
const root = createRoot(document.getElementById('root')!);
root.render(<App />);

// The bar is made for one meeting: it registers its listeners, then starts that meeting, once.
void openBar();
