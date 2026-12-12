import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { prepareLinkedPage } from '../lib/routeModules';
import { PillNav } from './PillNav';
import { UserMenu } from './UserMenu';
import { primaryNavigation } from '../data/navigation';
import { prepareGlobalMacroData } from '../lib/globalMacroTerminalPreload';
import { prepareAssistantData, prepareMarketData, prepareNewsData, prepareWorkbenchData } from '../lib/pagePreparation';
import { loadStrategyState } from '../lib/stockStrategyClient';

export function Shell({ children }: { children: ReactNode }) {
  const { hash, pathname } = useLocation();
  const autoHideNavigation = pathname === '/terminal' || (pathname === '/market' && hash === '#china-macro');
  const [touchNavigation, setTouchNavigation] = useState(() => {
    if (typeof window === 'undefined') return false;
    return !window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  });
  const [touchNavigationVisible, setTouchNavigationVisible] = useState(false);
  const touchNavigationTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const prepare = () => {
      if (document.hidden) return;
      if (pathname !== '/market') void prepareMarketData();
      if (pathname !== '/signals') void prepareNewsData();
      if (pathname !== '/assistant') void prepareAssistantData();
      if (pathname !== '/ibkr') void prepareWorkbenchData();
      if (pathname !== '/market/research') void loadStrategyState().catch(() => {});
    };
    prepare();
    const timer = window.setInterval(prepare, 30_000);
    document.addEventListener('visibilitychange', prepare);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', prepare); };
  }, [pathname]);

  useEffect(() => {
    if (pathname === '/terminal') return;
    const prepare = () => { if (!document.hidden) void prepareGlobalMacroData(); };
    prepare();
    const timer = window.setInterval(prepare, 30_000);
    document.addEventListener('visibilitychange', prepare);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', prepare); };
  }, [pathname]);

  const clearTouchNavigationTimer = useCallback(() => {
    if (touchNavigationTimerRef.current === null) return;
    window.clearTimeout(touchNavigationTimerRef.current);
    touchNavigationTimerRef.current = null;
  }, []);

  const revealTouchNavigation = useCallback(() => {
    if (!autoHideNavigation || !touchNavigation) return;

    clearTouchNavigationTimer();
    setTouchNavigationVisible(true);
    touchNavigationTimerRef.current = window.setTimeout(() => {
      setTouchNavigationVisible(false);
      touchNavigationTimerRef.current = null;
    }, 3200);
  }, [autoHideNavigation, clearTouchNavigationTimer, touchNavigation]);

  useEffect(() => {
    const finePointerMedia = window.matchMedia('(hover: hover) and (pointer: fine)');
    const updateTouchNavigation = () => {
      setTouchNavigation(!finePointerMedia.matches);
    };

    updateTouchNavigation();
    finePointerMedia.addEventListener?.('change', updateTouchNavigation);
    return () => finePointerMedia.removeEventListener?.('change', updateTouchNavigation);
  }, []);

  useEffect(() => {
    if (autoHideNavigation && touchNavigation) return;
    clearTouchNavigationTimer();
    setTouchNavigationVisible(false);
  }, [autoHideNavigation, clearTouchNavigationTimer, touchNavigation]);

  useEffect(() => clearTouchNavigationTimer, [clearTouchNavigationTimer]);

  return (
    <div onPointerOver={prepareLinkedPage} onFocus={prepareLinkedPage} onTouchStart={prepareLinkedPage}
      className={`min-h-screen bg-black text-ink ${autoHideNavigation ? 'market-auto-hide-shell' : ''}`}>
      {autoHideNavigation ? (
        <button
          type="button"
          className="market-nav-hover-zone"
          aria-label="显示顶部导航"
          aria-controls="sparkflow-global-navigation"
          aria-expanded={touchNavigationVisible}
          onPointerDown={revealTouchNavigation}
          onFocus={revealTouchNavigation}
        />
      ) : null}
      <header
        id="sparkflow-global-navigation"
        className={`sparkflow-shell-header fixed inset-x-0 top-0 z-50 h-[var(--nav-height)] ${autoHideNavigation ? 'market-auto-hide-header' : ''} ${touchNavigation ? 'is-touch-navigation' : ''} ${touchNavigationVisible ? 'is-touch-visible' : ''}`}
        onPointerDown={revealTouchNavigation}
        onFocusCapture={revealTouchNavigation}
      >
        <nav className="sparkflow-shell-nav">
          <PillNav items={primaryNavigation} activePath={pathname.startsWith('/council/') ? '/council' : pathname} trailing={<UserMenu />} />
        </nav>
      </header>
      <main>{children}</main>
    </div>
  );
}
