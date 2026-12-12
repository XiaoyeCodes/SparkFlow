import { motion } from 'framer-motion';
import type { ReactNode } from 'react';

type Props = { children: ReactNode; instant?: boolean; releaseBlur?: boolean };

export function PageTransition({ children, instant = false, releaseBlur = false }: Props) {
  // A settled blur(0px) can retain a full-page filter surface. Keep the
  // transform containing block and the original entry and exit keyframes.
  const settled = releaseBlur ? { transitionEnd: { filter: 'none' } } : {};
  return (
    <motion.div
      className="page-enter min-h-screen pt-[var(--nav-height)]"
      style={releaseBlur ? { willChange: 'transform' } : undefined}
      initial={instant ? false : { opacity: 0, y: 24, filter: 'blur(12px)' }}
      animate={{ opacity: 1, y: 0, filter: 'blur(0px)', ...settled }}
      exit={instant ? { opacity: 1, y: 0, filter: 'blur(0px)' } : { opacity: 0, y: -18, filter: 'blur(10px)' }}
      transition={{ duration: instant ? 0 : 0.72, ease: [0.19, 1, 0.22, 1] }}
    >
      {children}
    </motion.div>
  );
}
