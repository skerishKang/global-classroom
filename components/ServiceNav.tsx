import React from 'react';
import type { TranslationMap } from '../types';

export type ServicePage = 'classroom' | 'interview' | 'transcribe';

const PAGES: { id: ServicePage; href: string }[] = [
  { id: 'classroom', href: '/classroom' },
  { id: 'interview', href: '/interview' },
  { id: 'transcribe', href: '/transcribe' },
];

export default function ServiceNav({ active, labels, compact = false }: { active: ServicePage; compact?: boolean; labels: TranslationMap['header'] }) {
  return (
    <nav className={`flex gap-1 lg:shrink-0 ${compact ? 'col-span-2 row-start-2 min-w-0 flex-wrap lg:flex-nowrap' : 'flex-wrap'}`} aria-label={labels.menu}>
      {PAGES.map((page) => (
        <a
          key={page.id}
          href={page.href}
          aria-current={active === page.id ? 'page' : undefined}
          className={`inline-flex min-h-11 grow text-center items-center justify-center rounded-lg px-1.5 sm:px-2 lg:min-h-9 text-xs font-semibold transition-colors duration-150 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2 ${
            active === page.id ? 'bg-indigo-600 text-white shadow-sm hover:bg-indigo-700 hover:shadow-md' : 'bg-slate-100 text-slate-600 hover:bg-indigo-50 hover:text-indigo-700 hover:shadow-sm'
          }`}
        >
          {labels[page.id]}
        </a>
      ))}
    </nav>
  );
}
