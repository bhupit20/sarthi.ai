// Checks the Hinglish call option on SYNTHETIC speech: mixed Hindi + English
// sentences (and plain English as a regression check) spoken by the macOS
// Hindi voice (`say -v Lekha`), transcribed by the same multilingual Whisper
// model and the same decoding the app uses. The rule being checked: English
// words in Roman letters, Hindi words in Devanagari, nothing translated.
//
//   node scripts/hindi-clips.mjs              (macOS; uses the whisper-small and whisper-base.en models)
//   SARTHI_TTS="espeak-ng -v hi -w {out}" node scripts/hindi-clips.mjs   (Linux, much rougher voice)
//
// Ways compared (same audio):
//   forced-hi      checkpoint 3 as first built: language guess, then that language with no prompt (English words in Hindi come out in Devanagari)
//   guess+prompt   the app: language guess; Hindi is written after a short mixed-script Hinglish prompt (English words stay Roman), English as plain English
//   (A longer prompt with more English was tried on 4 Dec 2026 and did worse: mean CER 32% against 26%.)
//   base.en     the English call model, on the English clips only (speed and accuracy reference)
//
// Results are SIMULATED: a synthetic voice is far cleaner than a real call.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline, Tensor } from '@huggingface/transformers';

const MODEL = 'onnx-community/whisper-small';
const ENGLISH_MODEL = 'onnx-community/whisper-base.en';
const VOICE = process.env.SARTHI_VOICE ?? 'Lekha';
// Keep in step with HINGLISH_PROMPT in src/renderer/audio/models.ts. It shares no key word with the clips below.
const HINGLISH_PROMPT = 'आज की meeting में हम app का design, login page और delivery timeline discuss करेंगे। Client को हर Monday weekly update चाहिए।';
const CLIPS = [
  { kind: 'hinglish', text: 'Payment gateway के लिए हम Razorpay use करना चाहते हैं।', roman: ['payment', 'gateway', 'razorpay'], hindi: ['लिए', 'चाहते'] },
  { kind: 'hinglish', text: 'First version कब तक ready हो जाएगा?', roman: ['first', 'version', 'ready'], hindi: ['कब', 'तक'] },
  { kind: 'hinglish', text: 'हमारा budget पचास हज़ार है, उससे ज़्यादा नहीं।', roman: ['budget'], hindi: ['पचास', 'नहीं'] },
  { kind: 'hinglish', text: 'Website का homepage थोड़ा simple रखना है।', roman: ['website', 'homepage', 'simple'], hindi: ['थोड़ा', 'रखना'] },
  { kind: 'hinglish', text: 'क्या आप Shopify पर store setup कर सकते हैं?', roman: ['shopify', 'store', 'setup'], hindi: ['क्या', 'सकते'] },
  { kind: 'hinglish', text: 'Invoice next week भेज दीजिए, please.', roman: ['invoice', 'next', 'week', 'please'], hindi: ['भेज'] },
  { kind: 'english', text: 'Can you deliver the first version by Friday?', roman: ['deliver', 'first', 'version', 'friday'], hindi: [] },
  { kind: 'english', text: 'Our budget for the whole store is twelve thousand dollars.', roman: ['budget', 'whole', 'store'], hindi: [] },
  { kind: 'english', text: 'Please send me the invoice by next Monday.', roman: ['please', 'send', 'invoice', 'monday'], hindi: [] },
];

function readWav(path) {
  const buf = readFileSync(path);
  let fmt = null;
  for (let at = 12; at + 8 <= buf.length; ) {
    const id = buf.toString('ascii', at, at + 4);
    const size = buf.readUInt32LE(at + 4);
    if (id === 'fmt ') fmt = { format: buf.readUInt16LE(at + 8), rate: buf.readUInt32LE(at + 12), bits: buf.readUInt16LE(at + 22) };
    if (id === 'data') {
      const data = buf.subarray(at + 8, at + 8 + size);
      let samples;
      if (fmt?.format === 3 && fmt.bits === 32) samples = new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.length));
      else if (fmt?.bits === 16) samples = Float32Array.from({ length: data.length / 2 }, (_, i) => data.readInt16LE(i * 2) / 32768);
      else throw new Error(`Unsupported WAV format ${JSON.stringify(fmt)}`);
      return resample(samples, fmt.rate, 16000);
    }
    at += 8 + size + (size % 2);
  }
  throw new Error('No audio data in the WAV file');
}

function resample(x, from, to) {
  if (from === to) return x;
  const out = new Float32Array(Math.floor((x.length * to) / from));
  for (let i = 0; i < out.length; i++) {
    const p = (i * from) / to;
    const j = Math.floor(p);
    out[i] = (x[j] ?? 0) + ((x[j + 1] ?? 0) - (x[j] ?? 0)) * (p - j);
  }
  return out;
}

function speak(text, out) {
  const custom = process.env.SARTHI_TTS;
  if (custom) {
    const [cmd, ...args] = custom.replace('{out}', out).split(' ');
    execFileSync(cmd, [...args, text]);
  } else execFileSync('say', ['-v', VOICE, '-o', out, '--file-format=WAVE', '--data-format=LEF32@16000', text]);
}

// The loop cap: 8 tokens a second of audio for English; Devanagari needs about four times as many tokens per word.
const maxTokens = (audio, lang = 'en') => Math.min(224, Math.ceil((audio.length / 16000) * (lang === 'en' ? 8 : 30)) + 16);
// Checkpoint 3 as first built used 8 a second for Hindi too.
const oldMaxTokens = (audio) => Math.min(224, Math.ceil((audio.length / 16000) * 8) + 16);

/** The app's language guess (asr.worker.ts detect + models.ts spokenLanguage). */
async function guess(asr, features) {
  const ids = asr.tokenizer.model.tokens_to_ids;
  const { logits } = await asr.model({ input_features: features, decoder_input_ids: new Tensor('int64', BigInt64Array.from([BigInt(ids.get('<|startoftranscript|>'))]), [1, 1]) });
  const vocab = logits.dims.at(-1);
  const row = logits.data.subarray(logits.data.length - vocab);
  const score = (l) => row[ids.get(`<|${l}|>`)];
  return Math.max(score('hi'), score('ur')) > score('en') ? 'hi' : 'en';
}

/** The app's decoding (asr.worker.ts writeAsSpoken): a language token, optionally after a prompt, then only the new tokens are read. */
async function decode(asr, features, audio, lang, prompt, cap = maxTokens(audio, lang)) {
  const tok = asr.tokenizer;
  const ids = tok.model.tokens_to_ids;
  const init = [
    ...(prompt ? [ids.get('<|startofprev|>'), ...tok.encode(` ${prompt}`, { add_special_tokens: false })] : []),
    ids.get('<|startoftranscript|>'), ids.get(`<|${lang}|>`), ids.get('<|transcribe|>'), ids.get('<|notimestamps|>'),
  ];
  const out = await asr.model.generate({ inputs: features, decoder_input_ids: init, max_new_tokens: cap });
  const seq = Array.from(out.tolist ? out.tolist()[0] : out[0], Number);
  const fresh = seq.slice(init.length);
  return { text: tok.decode(fresh, { skip_special_tokens: true }).trim(), capped: fresh.filter((t) => t < ids.get('<|endoftext|>')).length >= cap };
}

const lower = (s) => s.toLowerCase();
const DEV = /[\u0900-\u097F]/;
function cer(ref, hyp) {
  const norm = (s) => [...s.toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim()];
  const a = norm(ref);
  const b = norm(hyp);
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return a.length ? prev[b.length] / a.length : 0;
}
const looped = (text) => /(\S+)(?:\s+\1){2,}/u.test(text) || /(\S{3,}?)\1{3,}/u.test(text);

function score(clip, text, capped) {
  const words = text.split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean);
  const romanWords = words.filter((w) => /^[a-z0-9]+$/i.test(w)).map(lower);
  const roman = clip.roman.filter((k) => romanWords.some((w) => w === k || w.startsWith(k))).length;
  const hindi = clip.hindi.filter((k) => text.includes(k)).length;
  // The rule: every English key word in Roman letters, Hindi present in Devanagari for Hinglish clips, no Devanagari in English clips.
  const rule = roman === clip.roman.length && (clip.kind === 'english' ? !DEV.test(text) : DEV.test(text));
  return { roman, hindi, rule, cer: cer(clip.text, text), loop: capped || looped(text) };
}

const dir = mkdtempSync(join(tmpdir(), 'sarthi-hinglish-'));
try {
  console.log(`SIMULATED Hinglish check: ${CLIPS.length} synthetic clips (${CLIPS.filter((c) => c.kind === 'hinglish').length} Hinglish, ${CLIPS.filter((c) => c.kind === 'english').length} English), voice ${process.env.SARTHI_TTS ? process.env.SARTHI_TTS.split(' ')[0] : VOICE}, model ${MODEL} (8-bit, CPU)`);
  let t = Date.now();
  const asr = await pipeline('automatic-speech-recognition', MODEL, { dtype: 'q8' });
  console.log(`whisper-small ready in ${((Date.now() - t) / 1000).toFixed(1)} s`);
  t = Date.now();
  const english = await pipeline('automatic-speech-recognition', ENGLISH_MODEL, { dtype: 'q8' });
  console.log(`whisper-base.en ready in ${((Date.now() - t) / 1000).toFixed(1)} s`);
  const ways = ['forced-hi', 'guess+prompt', 'base.en'];
  const totals = Object.fromEntries(ways.map((w) => [w, { n: 0, rule: 0, roman: 0, romanAll: 0, hindi: 0, hindiAll: 0, cer: 0, ms: 0, loops: 0 }]));
  const add = (way, clip, r, ms) => {
    const s = totals[way];
    s.n++;
    s.rule += r.rule ? 1 : 0;
    s.roman += r.roman;
    s.romanAll += clip.roman.length;
    s.hindi += r.hindi;
    s.hindiAll += clip.hindi.length;
    s.cer += r.cer;
    s.ms += ms;
    s.loops += r.loop ? 1 : 0;
  };
  for (const [i, clip] of CLIPS.entries()) {
    const out = join(dir, `clip${i}.wav`);
    speak(clip.text, out);
    const audio = readWav(out);
    console.log(`\n${clip.kind} clip ${i + 1} (${(audio.length / 16000).toFixed(1)} s): ${clip.text}`);
    const runs = [];
    // Each way is timed from the audio, including the feature extraction and any language guess.
    let began = Date.now();
    let f = (await asr.processor(audio)).input_features;
    const lang = await guess(asr, f);
    let r = await decode(asr, f, audio, lang, null, oldMaxTokens(audio));
    // As first built: the guess, then Hindi or English with no prompt and the 8-a-second cap.
    runs.push(['forced-hi', r, Date.now() - began, lang]);
    for (const [way, prompt] of [['guess+prompt', HINGLISH_PROMPT]]) {
      began = Date.now();
      f = (await asr.processor(audio)).input_features;
      const heard = await guess(asr, f);
      r = await decode(asr, f, audio, heard, heard === 'hi' ? prompt : null);
      runs.push([way, r, Date.now() - began, heard]);
    }
    if (clip.kind === 'english') {
      began = Date.now();
      const text = (await english(audio, { max_new_tokens: maxTokens(audio) })).text.trim();
      runs.push(['base.en', { text, capped: false }, Date.now() - began, 'en']);
    }
    for (const [way, res, ms, l] of runs) {
      const s = score(clip, res.text, res.capped);
      add(way, clip, s, ms);
      console.log(`  ${way.padEnd(13)} ${String(ms).padStart(5)} ms  lang ${l}  rule ${s.rule ? 'PASS' : 'fail'}  roman ${s.roman}/${clip.roman.length}  hindi ${s.hindi}/${clip.hindi.length}  CER ${(s.cer * 100).toFixed(0)}%${s.loop ? '  LOOP' : ''}  → ${res.text}`);
    }
  }
  console.log('\nSIMULATED totals (synthetic voice, Node on CPU):');
  for (const way of ways) {
    const s = totals[way];
    if (!s.n) continue;
    console.log(`  ${way.padEnd(13)} clips ${s.n}  script rule ${s.rule}/${s.n}  roman words ${s.roman}/${s.romanAll}  hindi words ${s.hindi}/${s.hindiAll}  mean CER ${((s.cer / s.n) * 100).toFixed(0)}%  mean ${Math.round(s.ms / s.n)} ms  loops ${s.loops}`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
