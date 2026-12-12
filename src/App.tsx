import { AnimatePresence } from 'framer-motion';
import { Component, lazy, Suspense, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Shell } from './components/Shell';
import { Stack } from './routes/Stack';
import { Artifacts } from './routes/Artifacts';
import { RouteScrollReset } from './components/RouteScrollReset';
import { StartupGate } from './components/StartupGate';
import { DailyBrief } from './routes/DailyBrief';
import { DailyBriefDetail } from './routes/DailyBriefDetail';
import { RiskRadar } from './routes/RiskRadar';
import { lazyPage, PageModuleFailure } from './lib/routeModules';

const Home = lazyPage('/', () => import('./routes/Home').then(m => ({ default: m.Home })));
const Market = lazyPage('/market', () => import('./routes/Market').then(m => ({ default: m.Market })));
const Assistant = lazyPage('/assistant', () => import('./routes/Assistant').then(m => ({ default: m.Assistant })));
const HyperspeedRoute = lazyPage('/hyperspeed', () => import('./routes/HyperspeedRoute').then(m => ({ default: m.HyperspeedRoute })));
const IbkrAccount = lazyPage('/ibkr', () => import('./routes/IbkrAccount').then(m => ({ default: m.IbkrAccount })));
const Trader = lazyPage('/trader', () => import('./routes/Trader').then(m => ({ default: m.Trader })));
const Signals = lazyPage('/signals', () => import('./routes/Signals').then(m => ({ default: m.Signals })));
const Starmap = lazyPage('/starmap', () => import('./routes/Starmap').then(m => ({ default: m.Starmap })));
const GalaxyRoute = lazyPage('/galaxy', () => import('./routes/GalaxyRoute').then(m => ({ default: m.GalaxyRoute })));
const Logs = lazyPage('/logs', () => import('./routes/Logs').then(m => ({ default: m.Logs })));
const StockStrategy = lazy(() => import('./routes/StockStrategy'));

// A failed chunk is cached by React.lazy. Keep navigation usable and offer a
// full page reload only on user action, so an offline tab never loops.
class PageModuleBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError(error: unknown) {
    if (!(error instanceof PageModuleFailure)) throw error;
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return <div role="alert" className="px-6 pt-32 text-white/80">
      页面资源加载失败，请检查网络后 <button type="button" className="underline" onClick={() => window.location.reload()}>重新加载</button>
    </div>;
  }
}

export default function App() {
  const location = useLocation();
  const preparedPage = ['/terminal', '/market', '/signals', '/assistant', '/ibkr'].includes(location.pathname);

  return (
    <StartupGate>
      <Shell>
        <RouteScrollReset />
        <AnimatePresence mode="wait" key={preparedPage ? location.pathname : 'pages'}>
          <PageModuleBoundary key={location.pathname}>
            <Suspense fallback={<div role="status" className="px-6 pt-32 text-white/60">正在打开页面…</div>}>
              <Routes location={location}>
                <Route path="/" element={<Home />} />
                <Route path="/signals" element={<Signals />} />
                <Route path="/signals/daily-hot" element={<Navigate to={`/signals${location.search}`} replace />} />
                <Route path="/trader" element={<Trader />} />
                <Route path="/terminal" element={<Market initialDashboardView="global" />} />
                <Route path="/market" element={<Market initialDashboardView="markets" />} />
                <Route path="/market/research" element={<Suspense fallback={<div className="px-6 pt-32 text-white/60">正在打开策略研究…</div>}><StockStrategy /></Suspense>} />
                <Route path="/risk-radar" element={<RiskRadar />} />
                <Route path="/council" element={<DailyBrief />} />
                <Route path="/council/details/:section" element={<DailyBriefDetail />} />
                <Route path="/assistant" element={<Assistant />} />
                <Route path="/starmap" element={<Starmap />} />
                <Route path="/galaxy" element={<GalaxyRoute />} />
                <Route path="/hyperspeed" element={<HyperspeedRoute />} />
                <Route path="/ibkr" element={<IbkrAccount />} />
                <Route path="/stack" element={<Stack />} />
                <Route path="/artifacts" element={<Artifacts />} />
                <Route path="/logs" element={<Logs />} />
              </Routes>
            </Suspense>
          </PageModuleBoundary>
        </AnimatePresence>
      </Shell>
    </StartupGate>
  );
}
