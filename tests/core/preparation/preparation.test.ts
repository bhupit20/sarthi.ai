import { describe, expect, it } from 'vitest';
import {
  buildContext,
  buildPreparationPrompt,
  compareOutcome,
  parsePreparation,
  preparationToText,
  summarySection,
  type ContextData,
  type Preparation,
} from '../../../src/core/preparation/preparation';
import type { Client, Meeting, ReviewItem } from '../../../src/core/shared/types';

const client = (id: string, name: string): Client => ({
  id,
  name,
  notes: `${name} notes`,
  importedNotes: '',
  meetCodes: [],
  createdAt: 1,
  profile: { project: 'FacilityMate', budget: '$5,000' },
});

const meeting = (clientId: string, summary: string | null, transcriptText = ''): Meeting => ({
  id: `m-${clientId}-${Math.random()}`,
  clientId,
  meetCode: '',
  startedAt: 1000,
  endedAt: 2000,
  transcript: transcriptText ? [{ speaker: 'Client', text: transcriptText, at: 1, own: false }] : [],
  summary,
});

const SUMMARY = ['Summary', 'We talked about the store.', 'Requirements', '- Visit reports', 'Decided', '- First version by Friday', 'Budget and timeline', '- Friday', 'I promised', '- Send the first version', 'Client promised', '- None', 'Open questions', '- Who approves leave?'].join('\n');

function contextData(patch: Partial<ContextData> = {}): ContextData {
  const a = client('a', 'Acme Co');
  return {
    client: a,
    project: { id: 'p1', name: 'FacilityMate', description: 'HR and field work', frameworks: ['Laravel', 'Flutter'] },
    profileText: 'Alan builds web and mobile apps.',
    pastMeetings: [meeting('a', SUMMARY), meeting('b', 'Other client summary that must never appear')],
    review: [
      { id: 'r1', clientId: 'a', meetingId: 'm-old', createdAt: 1, kind: 'commitment', owner: 'me', text: 'Send the first version', due: 'Friday', status: 'confirmed' },
      { id: 'r2', clientId: 'b', meetingId: 'm-x', createdAt: 1, kind: 'commitment', owner: 'me', text: 'Other client promise', due: '', status: 'confirmed' },
      { id: 'r3', clientId: 'a', meetingId: 'm-old', createdAt: 2, kind: 'fact', field: 'budget', value: '$9,999', status: 'proposed' },
    ] as ReviewItem[],
    passages: [
      { id: 'c1', docId: 'd1', clientId: 'a', docName: 'Acme brief.txt', index: 0, text: 'Acme wants visit reports every Friday.' },
      { id: 'c2', docId: 'd2', clientId: '', docName: 'Shared pricing.pdf', index: 0, text: 'Shared pricing is $900 for every store.' },
      { id: 'c3', docId: 'd3', clientId: 'b', docName: 'Other brief.txt', index: 0, text: 'Other client wants a red visit report.' },
    ],
    code: {
      chunks: [
        { id: 'k1', projectId: 'p1', clientId: 'a', sourceId: 's1', fileId: 'f1', path: 'app/VisitController.php', language: 'php', startLine: 7, endLine: 20, text: 'class VisitController { public function store() { return visit scheduling; } }' },
        { id: 'k2', projectId: 'p2', clientId: 'a', sourceId: 's1', fileId: 'f2', path: 'app/Other.php', language: 'php', startLine: 1, endLine: 5, text: 'visit scheduling for another project' },
        { id: 'k3', projectId: 'p1', clientId: 'b', sourceId: 's1', fileId: 'f3', path: 'app/Secret.php', language: 'php', startLine: 1, endLine: 5, text: 'visit scheduling for another client' },
      ],
      symbols: [],
    },
    ...patch,
  };
}

describe('preparation context isolation', () => {
  it('uses only the selected client and project, and never shared documents', () => {
    const ctx = buildContext(contextData(), 'Discuss visit scheduling and visit reports');
    expect(ctx.text).toContain('Acme Co');
    expect(ctx.text).toContain('Send the first version');
    expect(ctx.text).toContain('We talked about the store.');
    expect(ctx.text).not.toContain('Other client summary');
    expect(ctx.text).not.toContain('Other client promise');
    expect(ctx.text).not.toContain('Shared pricing');
    expect(ctx.text).not.toContain('Other brief');
    expect(ctx.text).not.toContain('another project');
    expect(ctx.text).not.toContain('another client');
    // A proposed fact is shown as unconfirmed, never as a confirmed fact.
    expect(ctx.confirmedFacts.join(' ')).not.toContain('$9,999');
    expect(ctx.text).toContain('NOT facts');
  });

  it('builds a prompt with the briefing and the verified context', () => {
    const ctx = buildContext(contextData(), 'visit reports');
    const { system, user } = buildPreparationPrompt({ briefing: 'Call with Adrian about Holiday Porter and visit reports', scheduledAt: null, context: ctx });
    expect(system).toContain('prepare for a client meeting');
    expect(system).toContain('CONFIRMED FACTS');
    expect(system).toContain('ASSUMPTIONS');
    expect(user).toContain('Holiday Porter');
  });
});

const ANSWER = [
  'PURPOSE:',
  'To agree the Holiday Porter plan with Adrian.',
  'OBJECTIVES:',
  '- Explain the backend',
  '- Confirm working hours',
  'EXPECTED OUTCOMES:',
  '- A decision on scheduling',
  'AGENDA:',
  '- [High] Holiday Porter scheduling | Explain: how location wise scheduling works | Confirm: working hours',
  '- [Normal] Reporting | Explain: the visit reports | Confirm: who receives them',
  'STRATEGY:',
  '- Start with scheduling, the decision everything else needs',
  'EXPECTED QUESTIONS:',
  '- Q: Can staff do Holiday Porter work during regular attendance? | A: Check first, the context does not confirm this.',
  'QUESTIONS TO ASK:',
  '- Who approves the reports?',
  'RISKS AND DEPENDENCIES:',
  '- Working hours are not confirmed',
  'CONFIRMED FACTS:',
  '- Budget: $5,000',
  'ASSUMPTIONS:',
  '- Adrian wants weekly reports',
  'RECOMMENDATIONS:',
  '- Ask for a named approver',
  'AVOID COMMITTING:',
  '- Do not promise a launch date',
].join('\n');

describe('preparation parser', () => {
  it('reads every section, with agenda priorities and expected questions', () => {
    const doc = parsePreparation(ANSWER);
    expect(doc.purpose).toContain('Holiday Porter plan');
    expect(doc.objectives).toEqual(['Explain the backend', 'Confirm working hours']);
    expect(doc.agenda).toHaveLength(2);
    expect(doc.agenda[0]).toEqual({ topic: 'Holiday Porter scheduling', priority: 'high', explain: 'how location wise scheduling works', confirm: 'working hours' });
    expect(doc.expectedQuestions[0]?.question).toContain('regular attendance');
    expect(doc.confirmedFacts).toEqual(['Budget: $5,000']);
    expect(doc.assumptions).toEqual(['Adrian wants weekly reports']);
    expect(doc.avoidCommitting).toEqual(['Do not promise a launch date']);
  });

  it('round-trips through text', () => {
    const doc = parsePreparation(ANSWER);
    expect(parsePreparation(preparationToText(doc))).toEqual(doc);
  });

  it('keeps an unstructured answer as the purpose instead of losing it', () => {
    const doc = parsePreparation('Just some free text about the meeting.');
    expect(doc.purpose).toContain('free text');
    expect(doc.agenda).toEqual([]);
  });
});

describe('outcome comparison', () => {
  const prep = (): Preparation => ({
    id: 'prep1',
    clientId: 'a',
    projectId: 'p1',
    title: 'Adrian call',
    scheduledAt: null,
    briefing: 'visit reports and first version',
    briefingLanguage: '',
    doc: { ...parsePreparation(ANSWER), agenda: [
      { topic: 'First version timeline', priority: 'high', explain: '', confirm: '' },
      { topic: 'Holiday Porter scheduling', priority: 'normal', explain: '', confirm: '' },
    ] },
    meetingId: '',
    outcome: null,
    createdAt: 1,
    updatedAt: 1,
  });

  it('finds discussed and missed topics, and only real decisions', () => {
    const m = meeting('a', SUMMARY, 'We discussed the first version and Friday delivery.');
    const review: ReviewItem[] = [
      { id: 'r9', clientId: 'a', meetingId: m.id, createdAt: 3, kind: 'commitment', owner: 'client', text: 'Share the roster', due: '', status: 'confirmed' },
      { id: 'r10', clientId: 'a', meetingId: m.id, createdAt: 4, kind: 'commitment', owner: 'me', text: 'A proposed promise', due: '', status: 'proposed' },
    ];
    const outcome = compareOutcome(prep(), m, review, 5000);
    expect(outcome.discussed).toEqual(['First version timeline']);
    expect(outcome.missed).toEqual(['Holiday Porter scheduling']);
    expect(outcome.decisions).toContain('First version by Friday');
    expect(outcome.decisions.join(' ')).toContain('Share the roster');
    expect(outcome.decisions.join(' ')).not.toContain('A proposed promise');
    expect(outcome.newRequirements).toEqual(['Visit reports']);
    expect(outcome.pendingQuestions).toEqual(['Who approves leave?']);
    expect(outcome.actionItems).toEqual(['Alan: Send the first version']);
  });

  it('refuses a meeting of another client', () => {
    expect(() => compareOutcome(prep(), meeting('b', SUMMARY), [], 1)).toThrow(/another client/);
  });

  it('reads summary sections by heading', () => {
    expect(summarySection(SUMMARY, 'Decided')).toEqual(['First version by Friday']);
    expect(summarySection(null, 'Decided')).toEqual([]);
  });
});
