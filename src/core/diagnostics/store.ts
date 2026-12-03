import type { KeyValueStore } from '../storage/kv';
import type { DiagReport } from './diagnostics';

const KEY = 'diagnostics';
/** Reports kept: the last few meetings, so a bad one can still be looked at the next day. */
export const REPORTS_KEPT = 5;

export interface SavedReport {
  /** The meeting this report belongs to. */
  id: string;
  report: DiagReport;
}

export async function loadReports(kv: KeyValueStore): Promise<SavedReport[]> {
  return (await kv.get<SavedReport[]>(KEY)) ?? [];
}

/** Save (or replace) the report of one meeting, newest first, keeping only the last few. */
export async function saveReport(kv: KeyValueStore, id: string, report: DiagReport): Promise<void> {
  const others = (await loadReports(kv)).filter((r) => r.id !== id);
  await kv.set(KEY, [{ id, report }, ...others].slice(0, REPORTS_KEPT));
}
