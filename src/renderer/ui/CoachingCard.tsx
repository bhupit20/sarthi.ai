import { coachCall, MIN_WORDS_FOR_TIPS } from '../../core/meeting/coaching';
import type { TranscriptLine } from '../../core/shared/types';
import { Icon } from './icons';

/** Speaking tips for one call, from its transcript (no AI, nothing sent). */
export function CoachingCard({ transcript, framed = true }: { transcript: TranscriptLine[]; framed?: boolean }) {
  const report = coachCall(transcript);
  const body =
    report.myWords < MIN_WORDS_FOR_TIPS ? (
      <p className="muted">
        {report.myWords === 0
          ? 'SARTHI did not hear your own voice in this call, so there are no speaking tips. Turn on “Listen to my microphone” in Settings.'
          : 'You said too little in this call for useful tips.'}
      </p>
    ) : (
      <>
        <dl className="coach-stats">
          <div>
            <dt>You talked</dt>
            <dd>{report.talkShare}%</dd>
          </div>
          <div>
            <dt>Filler words</dt>
            <dd>{report.fillerRate} per 100</dd>
          </div>
          <div>
            <dt>Long answers</dt>
            <dd>{report.longAnswers}</dd>
          </div>
          <div>
            <dt>Your questions</dt>
            <dd>{report.myQuestions}</dd>
          </div>
        </dl>
        <ul className="coach-tips">
          {report.tips.map((tip) => (
            <li key={tip.text} className={tip.kind === 'good' ? 'coach-good' : 'coach-improve'}>
              <Icon name={tip.kind === 'good' ? 'check' : 'zap'} size={16} />
              <span>{tip.text}</span>
            </li>
          ))}
        </ul>
      </>
    );
  if (!framed) return <div className="stack">{body}</div>;
  return (
    <section className="card stack" aria-labelledby="coach-title">
      <h2 className="section-label" id="coach-title">
        Coaching
      </h2>
      {body}
    </section>
  );
}
