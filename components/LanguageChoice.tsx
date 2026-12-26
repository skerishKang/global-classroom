import React from 'react';
import type { Language } from '../types';

// Only the displayed name changes. The language object used for speech,
// translation and saved sessions keeps its original name and code.
function languageName(language: Language) {
    return language.code === 'id' ? 'Bahasa Indonesia' : language.name.split(' (')[0];
}

interface ChoiceProps {
    label: string;
    title?: string;
    caption?: string;
    value: string;
    options: Language[];
    detect?: string;
    mobileName?: string;
    onChange: (language: Language) => void;
}

export default function LanguageChoice({ label, title, caption, value, options, detect, mobileName, onChange }: ChoiceProps) {
    const display = (language: Language) => language.code === 'auto' ? detect : languageName(language);
    const current = options.find(option => option.code === value);
    const name = current ? display(current) : value;
    return (
        <label className={`relative flex flex-col items-center justify-center rounded-xl text-xs font-bold text-slate-700 hover:bg-white focus-within:ring-2 focus-within:ring-indigo-600 ${caption ? 'min-h-14 min-w-0 flex-1 gap-1 lg:min-h-9 lg:gap-0' : 'min-h-11 min-w-11 px-1.5 bg-slate-100 lg:min-h-10 lg:px-3'}`}>
            {caption && <span aria-hidden="true">{caption}</span>}
            <span aria-hidden="true" className={`flex items-center justify-center gap-1 text-slate-900 ${caption ? 'text-[13px] sm:text-sm' : ''}`}>
                {mobileName && <span data-choice className="lg:hidden">{mobileName}</span>}
                <span data-choice className={mobileName ? 'hidden lg:block' : ''}>{name}</span>
                <svg className="size-3 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="m3 6 5 5 5-5" />
                </svg>
            </span>
            <select
                aria-label={label}
                title={title || label}
                className="absolute inset-0 h-full w-full cursor-pointer text-sm opacity-0"
                value={value}
                onChange={event => {
                    const selected = options.find(option => option.code === event.target.value);
                    if (selected) onChange(selected);
                }}
            >
                {options.map(option => <option key={option.code} value={option.code}>{display(option)}</option>)}
            </select>
        </label>
    );
}
