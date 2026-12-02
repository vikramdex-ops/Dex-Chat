// Vocabulary files (Hex's Labs: vocabulary files): bring terms in from a CSV (the first column of
// each row; a header row such as "Term" or "Word" is skipped; a second column "sounds like" is
// added too, so a name can be taught how it is said), or save the list as one.
import { useRef } from 'react';
import { parseCsv, toCsv } from '@dex/core';
import { Icon, useToast } from '../ui.tsx';

export function termsFromCsv(text: string): string[] {
  const rows = parseCsv(text).filter((r) => r.some((c) => c.trim()));
  if (rows.length && /^(?:term|terms|word|words|name|phrase|vocabulary)$/i.test((rows[0][0] ?? '').trim())) rows.shift();
  return [...new Set(rows.flatMap((r) => [r[0], r[1]]).map((c) => (c ?? '').replace(/\s+/g, ' ').trim()).filter((c) => c.length >= 2 && c.length <= 60))];
}

export function VocabFileButtons({ words, onImport, name }: { words: string[]; onImport: (merged: string[]) => void; name: string }) {
  const toast = useToast();
  const pick = useRef<HTMLInputElement>(null);
  const exportCsv = () => {
    const blob = new Blob([toCsv([['Term'], ...words.map((w) => [w])])], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${name}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  return (
    <span className="row-actions" style={{ justifyContent: 'flex-start' }}>
      <button type="button" className="btn ghost sm" onClick={() => pick.current?.click()}><Icon name="add-box" size={13} />Import CSV</button>
      <button type="button" className="btn ghost sm" disabled={!words.length} onClick={exportCsv}><Icon name="download" size={13} />Export CSV</button>
      <input ref={pick} type="file" accept=".csv,text/csv,.txt" hidden onChange={(e) => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (!f) return;
        void f.text().then((t) => {
          const got = termsFromCsv(t);
          const merged = [...new Set([...words, ...got])];
          onImport(merged);
          toast(`${merged.length - words.length} new ${merged.length - words.length === 1 ? 'term' : 'terms'} added`);
        }).catch((err: Error) => toast(err.message, true));
      }} />
    </span>
  );
}
