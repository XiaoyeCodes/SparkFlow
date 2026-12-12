import { lazy, type ComponentType } from 'react';
import { preloadGlobalMacroTerminal } from './globalMacroTerminalPreload';

// Capture the original entry before a later navigation first imports Home.
export const initialEntryIsHome = typeof window !== 'undefined' && window.location.pathname === '/';
export class PageModuleFailure extends Error {
  constructor() { super('页面资源加载失败'); }
}
const prefetched = new Set<string>();
const modules = new Map<string, () => Promise<unknown>>();

export function lazyPage<T extends ComponentType>(path: string, load: () => Promise<{ default: T }>) {
  modules.set(path, load);
  return lazy(async () => {
    try {
      return await load();
    } catch (error) {
      console.error('[route] Unable to load', path, error);
      throw new PageModuleFailure();
    }
  });
}

// Dynamic imports share the browser's module cache. Speculation must never
// navigate, block a click or turn a failed prefetch into a rejected lazy page.
export function prepareLinkedPage(event: { target: EventTarget }) {
  const link = event.target instanceof Element ? event.target.closest('a') : null;
  if (!link || link.origin !== location.origin) return;
  const path = link.pathname;
  if (path === location.pathname || prefetched.has(path)) return;
  const load = modules.get(path === '/terminal' ? '/market' : path);
  if (!load) return;
  prefetched.add(path);
  if (path === '/terminal') void preloadGlobalMacroTerminal().catch(() => undefined);
  void load().catch(() => prefetched.delete(path));
}
