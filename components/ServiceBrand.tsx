import React from 'react';
import { BrandLogo } from './BrandLogo';

export default function ServiceBrand({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="flex items-center shrink-0 gap-1 sm:gap-2">
      <BrandLogo className="size-8 shrink-0 sm:size-10" />
      <div className="min-w-0 group" title={title}>
        <h1 className="whitespace-nowrap text-sm min-[390px]:text-base sm:text-xl font-black text-gray-900 tracking-tight leading-tight sm:leading-none sm:uppercase transition-colors group-hover:text-indigo-600">{title}</h1>
        <p className="hidden sm:block break-keep text-xs text-gray-600 font-bold tracking-wider sm:tracking-widest mt-1 uppercase transition-colors group-hover:text-indigo-600">{subtitle}</p>
      </div>
    </div>
  );
}
