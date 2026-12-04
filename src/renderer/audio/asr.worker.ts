/// <reference lib="webworker" />
import { env, pipeline, Tensor, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';
import { DETECT_LANGUAGES, MODEL, hinglishStart, maxSpokenTokens, spokenLanguage, type LanguageScores, type TranscribeOptions } from './models';

/**
 * Speech to text on this Mac. The model is downloaded once from Hugging Face
 * and then kept in the app's cache; audio never leaves the computer. Each
 * worker runs one model: the English call model, or the multilingual model
 * for the owner's spoken instructions.
 */
type Request =
  | { type: 'load'; model?: string; modelHost?: string }
  | { type: 'transcribe'; id: number; audio: Float32Array; options?: TranscribeOptions }
  | { type: 'detect'; id: number; audio: Float32Array };
export type WorkerReply =
  | { type: 'progress'; loaded: number; total: number }
  | { type: 'ready'; device: string }
  | { type: 'text'; id: number; text: string }
  | { type: 'language'; id: number; scores: LanguageScores }
  | { type: 'error'; id?: number; message: string };

declare const self: DedicatedWorkerGlobalScope;

env.allowLocalModels = false;
// The speech engine's own files ship with the app, so no CDN is needed.
if (env.backends.onnx.wasm) env.backends.onnx.wasm.wasmPaths = new URL('./', self.location.href).href;

// The library's own overloads are too complex for TypeScript here; this is the one used.
const createPipeline = pipeline as unknown as (
  task: 'automatic-speech-recognition',
  model: string,
  options: { device: string | Record<string, string>; dtype: string | Record<string, string>; progress_callback(p: { status: string; file?: string; loaded?: number; total?: number }): void },
) => Promise<AutomaticSpeechRecognitionPipeline>;

type Adapter = { features: { has(name: string): boolean } };

let asr: Promise<AutomaticSpeechRecognitionPipeline> | null = null;
let modelName = MODEL;
const files = new Map<string, { loaded: number; total: number }>();

/**
 * The call model keeps its tested settings. The voice model runs its encoder
 * (the heavy part) on the GPU in full precision and its decoder on the
 * processor with 8-bit weights: measured on this Mac, the only mix that is
 * both accurate for Hindi and fast (about 2 s). A 16-bit decoder on the GPU
 * repeated words, a 4-bit one garbled Hindi, a 16-bit encoder lost words, and
 * everything on the processor took 13 s. About 510 MB, downloaded once.
 */
type Dtype = string | Record<string, string>;
type Device = string | Record<string, string>;
function precision(model: string, adapter: Adapter | null): { device: Device; dtype: Dtype } {
  if (!adapter) return { device: 'wasm', dtype: 'q8' };
  if (model === MODEL) return { device: 'webgpu', dtype: 'fp32' };
  return {
    device: { encoder_model: 'webgpu', decoder_model_merged: 'wasm' },
    dtype: { encoder_model: 'fp32', decoder_model_merged: 'q8' },
  };
}

async function load(): Promise<AutomaticSpeechRecognitionPipeline> {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<Adapter | null> } }).gpu;
  const adapter = gpu ? await gpu.requestAdapter().catch(() => null) : null;
  const { device, dtype } = precision(modelName, adapter);
  const model = await createPipeline('automatic-speech-recognition', modelName, {
    device,
    dtype,
    progress_callback: (p) => {
      if (p.status !== 'progress' || !p.file) return;
      files.set(p.file, { loaded: p.loaded ?? 0, total: p.total ?? 0 });
      let loaded = 0;
      let total = 0;
      for (const f of files.values()) {
        loaded += f.loaded;
        total += f.total;
      }
      self.postMessage({ type: 'progress', loaded, total } satisfies WorkerReply);
    },
  });
  // The first run compiles the GPU programs, which can take seconds. Do it
  // now, on a second of silence, so the first real words are not slowed.
  await model(new Float32Array(16000), modelName === MODEL ? {} : { language: 'english', task: 'transcribe' }).catch(() => {});
  self.postMessage({ type: 'ready', device: typeof device === 'string' ? device : 'webgpu+wasm' } satisfies WorkerReply);
  return model;
}

/**
 * Whisper's own guess at the spoken language: the scores of its language
 * tokens right after the start token. The library does not expose this, so
 * one decoder step is run by hand.
 */
const features = async (model: AutomaticSpeechRecognitionPipeline, audio: Float32Array): Promise<Tensor> =>
  (await (model.processor as unknown as (a: Float32Array) => Promise<{ input_features: Tensor }>)(audio)).input_features;
const tokenIds = (model: AutomaticSpeechRecognitionPipeline) => (model.tokenizer as unknown as { model: { tokens_to_ids: Map<string, number> } }).model.tokens_to_ids;

async function detect(model: AutomaticSpeechRecognitionPipeline, audio: Float32Array, input_features?: Tensor): Promise<LanguageScores> {
  const ids = tokenIds(model);
  const start = ids.get('<|startoftranscript|>');
  if (start === undefined) throw new Error('This speech model cannot tell languages apart.');
  input_features ??= await features(model, audio);
  const run = model.model as unknown as (inputs: Record<string, Tensor>) => Promise<{ logits: Tensor }>;
  const { logits } = await run({ input_features, decoder_input_ids: new Tensor('int64', BigInt64Array.from([BigInt(start)]), [1, 1]) });
  const vocab = logits.dims[logits.dims.length - 1]!;
  const data = logits.data as Float32Array;
  const row = data.subarray(data.length - vocab);
  const scores = {} as LanguageScores;
  for (const lang of DETECT_LANGUAGES) scores[lang] = row[ids.get(`<|${lang}|>`) ?? 0] ?? Number.NEGATIVE_INFINITY;
  return scores;
}

/**
 * One Hinglish utterance: Whisper's language guess, then English as plain
 * English, or Hindi after the mixed-script prompt so English words stay in
 * Roman letters (models.ts HINGLISH_PROMPT). Never translated; capped
 * against loops (maxSpokenTokens).
 */
async function writeHinglish(model: AutomaticSpeechRecognitionPipeline, audio: Float32Array): Promise<string> {
  const input = await features(model, audio);
  const language = spokenLanguage(await detect(model, audio, input));
  const tokenizer = model.tokenizer as unknown as {
    encode(text: string, o: { add_special_tokens: boolean }): number[];
    decode(ids: number[], o: { skip_special_tokens: boolean }): string;
  };
  const start = hinglishStart(tokenIds(model), (text) => tokenizer.encode(text, { add_special_tokens: false }), language);
  const generate = (model.model as unknown as { generate(o: Record<string, unknown>): Promise<Tensor> }).generate.bind(model.model);
  const out = await generate({ inputs: input, decoder_input_ids: start, max_new_tokens: maxSpokenTokens(audio.length, language) });
  const sequence = (out.tolist() as Array<Array<number | bigint>>)[0]!.map(Number);
  return tokenizer.decode(sequence.slice(start.length), { skip_special_tokens: true });
}

self.onmessage = async (event: MessageEvent<Request>) => {
  const message = event.data;
  try {
    if (message.type === 'load') {
      if (message.model) modelName = message.model;
      if (message.modelHost) {
        // Automated tests serve the model locally.
        env.remoteHost = message.modelHost;
        env.remotePathTemplate = '{model}/';
        env.useBrowserCache = false;
      }
    }
    asr ??= load();
    const model = await asr;
    if (message.type === 'detect') {
      self.postMessage({ type: 'language', id: message.id, scores: await detect(model, message.audio) } satisfies WorkerReply);
      return;
    }
    if (message.type !== 'transcribe') return;
    if (message.options?.hinglish && modelName !== MODEL) {
      self.postMessage({ type: 'text', id: message.id, text: await writeHinglish(model, message.audio) } satisfies WorkerReply);
      return;
    }
    const options = message.options?.language ? { language: message.options.language, task: 'transcribe' } : {};
    const result = await model(message.audio, options);
    const text = Array.isArray(result) ? result.map((r) => r.text).join(' ') : result.text;
    self.postMessage({ type: 'text', id: message.id, text } satisfies WorkerReply);
  } catch (error) {
    if (message.type === 'load') asr = null;
    self.postMessage({
      type: 'error',
      id: message.type === 'load' ? undefined : message.id,
      message: error instanceof Error ? error.message : String(error),
    } satisfies WorkerReply);
  }
};
