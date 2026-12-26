import { TRANSLATIONS } from '../constants';
import React, { useState } from 'react';

interface InterviewToolsBarProps {
  uiLangCode: string;
  glossaryText: string;
  onGlossaryChange: (value: string) => void;
}

const InterviewToolsBar: React.FC<InterviewToolsBarProps> = ({
  uiLangCode,
  glossaryText,
  onGlossaryChange,
}) => {
  const t = TRANSLATIONS[uiLangCode];
  const [glossaryOpen, setGlossaryOpen] = useState(false);

  return (
    <div className="shrink-0 border-b border-gray-100 bg-white/90 px-3 py-2">
      <div className="mx-auto flex max-w-5xl items-center gap-2">
        <button
          type="button"
          onClick={() => setGlossaryOpen((open) => !open)}
          className={`rounded-full px-3 py-1.5 text-xs font-bold transition ${glossaryOpen ? 'bg-slate-800 text-white' : 'bg-slate-100 text-slate-700'}`}
        >
          {t.screen.glossary}
        </button>
        <span className="min-w-0 text-xs leading-relaxed text-gray-600">
          {t.screen.glossaryInput}
        </span>
      </div>

      {glossaryOpen && (
        <div className="mx-auto mt-2 max-w-5xl">
          <textarea
            value={glossaryText}
            onChange={(event) => onGlossaryChange(event.target.value)}
            rows={4}
            aria-label={t.screen.glossary}
            placeholder={t.dialogs.settingsGlossaryExample}
            className="min-h-24 w-full resize-y rounded-xl border border-gray-200 bg-gray-50 p-3 text-sm outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100"
          />
          <p className="mt-1 text-xs leading-relaxed text-gray-600">
            {t.dialogs.settingsGlossaryHint}
          </p>
        </div>
      )}
    </div>
  );
};

export default InterviewToolsBar;
