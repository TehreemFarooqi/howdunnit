import { createRoot } from 'react-dom/client';
import '../common/design/index.css';
import './app.css';
import '../common/ask.css';
import { initTheme } from '../common/design/theme';
import { App } from './App';

initTheme({});
createRoot(document.getElementById('root')!).render(<App />);
