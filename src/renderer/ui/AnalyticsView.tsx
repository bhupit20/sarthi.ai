import { useEffect, useMemo, useState } from 'react';
import {
  analyticsCsv,
  computeAnalytics,
  formatMinutes,
  type AnalyticsRange,
  type WeekBucket,
} from '../../core/meeting/analytics';
import type { Client, Meeting, ReviewItem } from '../../core/shared/types';
import type { Db } from '../../core/storage/db';
import { formatDate } from './format';
import { Icon } from './icons';
import { Banner, PageHead } from './ui';

interface Data {
  clients: Client[];
  meetings: Meeting[];
  review: ReviewItem[];
}

const RANGES: Array<{ value: AnalyticsRange; label: string }> = [
  { value: 4, label: 'Last 4 weeks' },
  { value: 12, label: 'Last 12 weeks' },
  { value: 'all', label: 'All time' },
];

const shortDay = (ms: number) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/** Every client's meetings and promises, read from this Mac. */
async function loadData(db: Db): Promise<Data> {
  const clients = await db.listClients();
  const [meetings, review] = await Promise.all([
    Promise.all(clients.map((c) => db.listMeetings(c.id))),
    Promise.all(clients.map((c) => db.listReview(c.id).catch(() => [] as ReviewItem[]))),
  ]);
  return { clients, meetings: meetings.flat(), review: review.flat() };
}

/** Calls per week: one bar per week; hover or focus a bar for its numbers. */
function WeekChart({ weeks }: { weeks: WeekBucket[] }) {
  const max = Math.max(1, ...weeks.map((w) => w.calls));
  // Label every bar when there are few, else about six of them.
  const every = Math.max(1, Math.ceil(weeks.length / 6));
  return (
    <div className="week-chart">
      <div className="week-chart-axis" aria-hidden="true">
        <span>{max}</span>
        <span>0</span>
      </div>
      <div className="week-chart-bars" role="list" aria-label="Calls per week">
        {weeks.map((w, i) => {
          const tip = `Week of ${shortDay(w.start)}: ${w.calls} ${w.calls === 1 ? 'call' : 'calls'}, ${formatMinutes(w.minutes)}`;
          return (
            <div className="week-col" role="listitem" key={w.start} tabIndex={0} aria-label={tip} data-tip={tip}>
              <div className="week-bar-area">
                {w.calls > 0 && <span className="week-bar" style={{ height: `${(w.calls / max) * 100}%` }} />}
              </div>
              <span className="week-label" aria-hidden="true">
                {i % every === 0 || i === weeks.length - 1 ? shortDay(w.start) : ''}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function AnalyticsView({ db, now }: { db: Db; now(): number }) {
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);
  const [range, setRange] = useState<AnalyticsRange>(4);
  const [clientId, setClientId] = useState('');

  useEffect(() => {
    let alive = true;
    loadData(db)
      .then((d) => alive && setData(d))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [db]);

  const result = useMemo(
    () => (data ? computeAnalytics(data.meetings, data.clients, data.review, { range, clientId }, now()) : null),
    [data, range, clientId, now],
  );

  const exportCsv = () => {
    if (!result) return;
    const url = URL.createObjectURL(new Blob([analyticsCsv(result.rows)], { type: 'text/csv' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `sarthi-calls-${new Date(now()).toISOString().slice(0, 10)}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const promises = result ? result.promisesKept + result.promisesOpen : 0;
  const value = (text: string) => (result ? text : '…');

  return (
    <div className="column analytics">
      <PageHead
        title="Analytics"
        description="Your calls over time, worked out on this Mac from saved sessions. Nothing is sent anywhere."
        actions={
          <button className="btn" onClick={exportCsv} disabled={!result || result.rows.length === 0}>
            <Icon name="download" size={16} />
            Export CSV
          </button>
        }
      />

      <div className="filter-row">
        <div className="field">
          <label className="field-label" htmlFor="analytics-range">
            Dates
          </label>
          <select
            id="analytics-range"
            value={String(range)}
            onChange={(e) => setRange(e.target.value === 'all' ? 'all' : e.target.value === '12' ? 12 : 4)}
          >
            {RANGES.map((r) => (
              <option key={r.value} value={String(r.value)}>
                {r.label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="field-label" htmlFor="analytics-client">
            Client
          </label>
          <select id="analytics-client" value={clientId} onChange={(e) => setClientId(e.target.value)}>
            <option value="">All clients</option>
            {data?.clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {failed && <Banner kind="error">SARTHI could not read your saved calls. Restart the app and try again.</Banner>}

      <dl className="coach-stats kpis" aria-busy={!result}>
        <div>
          <dt>Calls</dt>
          <dd>{value(String(result?.calls))}</dd>
        </div>
        <div>
          <dt>Time on calls</dt>
          <dd>{value(formatMinutes(result?.minutes ?? 0))}</dd>
        </div>
        <div>
          <dt>You talked</dt>
          <dd>{value(result?.myShare == null ? '—' : `${result.myShare}%`)}</dd>
        </div>
        <div>
          <dt>Filler words</dt>
          <dd>{value(result?.fillerRate == null ? '—' : `${result.fillerRate} per 100`)}</dd>
        </div>
        <div>
          <dt>Promises kept</dt>
          <dd>{value(promises ? `${result!.promisesKept} of ${promises}` : '—')}</dd>
        </div>
      </dl>
      {result && result.calls > 0 && result.myShare === null && (
        <p className="field-help">“You talked” and filler words need your microphone. Turn on “Listen to my microphone” in Settings.</p>
      )}

      <section className="card stack" aria-labelledby="chart-title">
        <h2 className="section-label" id="chart-title">
          Calls per week
        </h2>
        {result ? <WeekChart weeks={result.weeks} /> : <div className="week-chart week-chart-loading" aria-hidden="true" />}
      </section>

      <section className="card stack" aria-labelledby="table-title">
        <h2 className="section-label" id="table-title">
          Calls
        </h2>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Client</th>
                <th scope="col" className="num">
                  Length
                </th>
                <th scope="col" className="num">
                  You talked
                </th>
                <th scope="col" className="num">
                  Fillers per 100
                </th>
                <th scope="col" className="num">
                  Your promises
                </th>
              </tr>
            </thead>
            <tbody>
              {result?.rows.map((r) => (
                <tr key={r.id}>
                  <td>{formatDate(r.startedAt)}</td>
                  <td>{r.clientName}</td>
                  <td className="num">{formatMinutes(r.minutes)}</td>
                  <td className="num">{r.myShare === null ? '—' : `${r.myShare}%`}</td>
                  <td className="num">{r.fillerRate === null ? '—' : r.fillerRate}</td>
                  <td className="num">{r.promises}</td>
                </tr>
              ))}
              {result && result.rows.length === 0 && (
                <tr>
                  <td colSpan={6} className="table-empty">
                    No calls in these dates. Saved sessions show here after each call.
                  </td>
                </tr>
              )}
              {!result && !failed && (
                <tr>
                  <td colSpan={6} className="table-empty">
                    Reading your calls…
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
