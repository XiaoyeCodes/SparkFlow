import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import './styles/globals.css';
import { prepareGlobalMacroData, preloadGlobalMacroTerminal } from './lib/globalMacroTerminalPreload';
import { prepareAssistantData, prepareMarketData, prepareNewsData, prepareWorkbenchData } from './lib/pagePreparation';

// Preserve data freshness on all entry points. Defer off-screen WebGL setup
// until after first paint, unless the user is entering the terminal directly.
void prepareGlobalMacroData();
const warmTerminal = () => { void preloadGlobalMacroTerminal().catch(() => undefined); };
if (location.pathname === '/terminal') warmTerminal();
else window.setTimeout(() => {
  if (window.requestIdleCallback) window.requestIdleCallback(warmTerminal, { timeout: 2000 });
  else warmTerminal();
}, 1200);
void prepareMarketData();
void prepareNewsData();
void prepareAssistantData();
void prepareWorkbenchData();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <BrowserRouter>
    <App />
  </BrowserRouter>
);
