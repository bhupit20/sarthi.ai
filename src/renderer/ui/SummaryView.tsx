import type { ReactNode } from 'react';
import { SUMMARY_HEADINGS } from '../../core/meeting/prompts';

/** Headings of the current notes and of notes written before they changed. */
const HEADINGS = new Set([...SUMMARY_HEADINGS, 'Decided', 'Open questions', 'I promised', 'Client promised'].map((h) => h.toLowerCase()));

/** "**Decided:**", "## Decided" or "Decided" → "Decided" when it is a known heading. */
function headingOf(line: string): string | null {
  const plain = line.replace(/^#+\s*/, '').replace(/[*_]/g, '').replace(/:\s*$/, '').trim();
  return HEADINGS.has(plain.toLowerCase()) ? plain : null;
}

/** One line for a list: the first prose sentence of the notes, else their first point. */
export function summaryHeadline(text: string): string {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const prose = lines.find((l) => !headingOf(l) && !/^(?:[-*•]|\d+[.)])\s+/.test(l));
  const point = lines.find((l) => /^(?:[-*•]|\d+[.)])\s+/.test(l) && !/^[-*•]\s*none\.?$/i.test(l));
  const line = prose ?? point?.replace(/^(?:[-*•]|\d+[.)])\s+/, '') ?? '';
  const sentence = line.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? line;
  return sentence.length > 140 ? `${sentence.slice(0, 139).trimEnd()}…` : sentence;
}

/** The after-meeting notes with real headings and lists, instead of raw text. */
export function SummaryView({ text }: { text: string }) {
  const out: ReactNode[] = [];
  let items: string[] = [];
  const flush = () => {
    if (!items.length) return;
    out.push(
      <ul key={`l${out.length}`}>
        {items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>,
    );
    items = [];
  };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const heading = headingOf(line);
    if (heading) {
      flush();
      out.push(<h3 key={`h${out.length}`}>{heading}</h3>);
    } else if (/^(?:[-*•]|\d+[.)])\s+/.test(line)) {
      items.push(line.replace(/^(?:[-*•]|\d+[.)])\s+/, ''));
    } else {
      flush();
      out.push(<p key={`p${out.length}`}>{line}</p>);
    }
  }
  flush();
  return <div className="summary-view">{out}</div>;
}
