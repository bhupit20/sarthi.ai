// End-to-end: the real Electron app on a (virtual) display, the real audio
// pipeline (voice detector + Whisper) on a recorded voice, and stand-in AI
// replies. Run: npm run e2e   (on Linux: xvfb-run -a npm run e2e)
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const { _electron: electron } = require('playwright');
const out = resolve('e2e-out');
mkdirSync(out, { recursive: true });

// The speech model is fetched once with Node (which uses the network proxy),
// then served to the app locally.
const models = join(out, 'models');
// The app uses the small q8 files on the CPU and the fp32 files with WebGPU
// (most Macs), so the test keeps both.
if (!existsSync(join(models, 'onnx-community/whisper-base.en/onnx/encoder_model.onnx'))) {
  console.log('downloading the speech model for the test…');
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { pipeline, env } from '@huggingface/transformers';
    env.cacheDir = ${JSON.stringify(models)};
    await pipeline('automatic-speech-recognition', 'onnx-community/whisper-base.en', { dtype: 'q8' });
    await pipeline('automatic-speech-recognition', 'onnx-community/whisper-base.en', { dtype: 'fp32' });
  `], { stdio: 'inherit', env: { ...process.env, NODE_USE_ENV_PROXY: '1' } });
}
// The multilingual model for spoken instructions: q8 on the CPU; with WebGPU,
// a 32-bit encoder on the GPU and the q8 decoder on the CPU.
if (!existsSync(join(models, 'onnx-community/whisper-small/onnx/encoder_model.onnx'))) {
  console.log('downloading the voice-instruction model for the test…');
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { pipeline, env } from '@huggingface/transformers';
    env.cacheDir = ${JSON.stringify(models)};
    const get = (dtype) => pipeline('automatic-speech-recognition', 'onnx-community/whisper-small', { dtype }).catch((e) => console.log('(downloaded; not runnable here:', e.message, ')'));
    await get('q8');
    await get({ encoder_model: 'fp32', decoder_model_merged: 'q8' });
  `], { stdio: 'inherit', env: { ...process.env, NODE_USE_ENV_PROXY: '1' } });
}

let failed = false;
const check = (ok, label) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`);
  if (!ok) failed = true;
};

// Window titles the call detector "sees" (test mode reads them from this file).
const callTitles = join(mkdtempSync(join(tmpdir(), 'sarthi-calls-')), 'titles.txt');
writeFileSync(callTitles, '');

const app = await electron.launch({
  // The electron package exports the binary's path for this platform (Linux and Mac differ).
  executablePath: require('electron'),
  args: [resolve('.'), '--no-sandbox'],
  env: {
    ...process.env,
    SARTHI_TEST: '1',
    SARTHI_USER_DATA: mkdtempSync(join(tmpdir(), 'sarthi-')),
    SARTHI_TEST_CALL_AUDIO: resolve('tests/fixtures/jfk-16k.wav'),
    // "इस जवाब को थोड़ा टेक्निकल बनाओ और बताओ कि पहले मौजूदा विज़िट मॉड्यूल चेक करेंगे।" (macOS voice Lekha)
    SARTHI_TEST_VOICE_AUDIO: resolve('tests/fixtures/hindi-instruction-16k.wav'),
    // A small Laravel + Flutter project (with a sample .env and vendor/ that must be left out).
    SARTHI_TEST_PROJECT_DIR: resolve('tests/fixtures/sample-project'),
    SARTHI_TEST_MODELS: models,
    SARTHI_TEST_CALL_TITLES: callTitles,
  },
});

const errors = [];
const byUrl = async (part) => {
  for (let i = 0; i < 50; i++) {
    const w = app.windows().find((p) => p.url().includes(part));
    if (w) return w;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no window ${part}`);
};
/**
 * The fake AI gives every question the same replies, so the same Short reply can be on the page more than
 * once when two cards are visible (the answer on screen, plus a pinned one or one being rewritten). Wait for
 * it in the answer on screen, and log where any other copy is so a real duplicate would be noticed.
 */
const onScreen = async (page, text, when) => {
  await page.locator('.reply-short').getByText(text).waitFor();
  const all = page.getByText(text);
  const count = await all.count();
  if (count > 1) {
    const where = await all.evaluateAll((els) => els.map((e) => e.closest('[aria-label]')?.getAttribute('aria-label') || e.closest('[class]')?.className || e.tagName));
    console.log(`     note: the Short reply is on the copilot ${count} times ${when}:`, JSON.stringify(where));
  }
};

const shot = async (name) => {
  const png = await app.evaluate(async ({ BrowserWindow }, part) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes(part));
    return (await w.webContents.capturePage()).toPNG().toString('base64');
  }, name.startsWith('copilot') ? 'copilot' : 'dashboard');
  writeFileSync(join(out, `${name}.png`), Buffer.from(png, 'base64'));
};
const sizeWindow = (part, width, height) =>
  app.evaluate(({ BrowserWindow }, [p, w, h]) => {
    const win = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes(p));
    win.setMinimumSize(300, 300);
    win.setSize(w, h);
  }, [part, width, height]);
const fits = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

try {
  const dash = await byUrl('dashboard');
  const copilot = await byUrl('copilot');
  for (const p of [dash, copilot]) {
    p.on('pageerror', (e) => errors.push(String(e)));
    // onnxruntime prints its WebGPU performance warnings ("[W:onnxruntime") as console errors.
    p.on('console', (m) => m.type() === 'error' && !m.text().includes('[W:onnxruntime') && errors.push(m.text()));
  }
  dash.setDefaultTimeout(15000);
  copilot.setDefaultTimeout(15000);
  await dash.getByRole('heading', { name: /Good (morning|afternoon|evening)/ }).waitFor();
  check(true, 'dashboard opens on Home');

  const flags = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((w) => ({ url: w.webContents.getURL(), onTop: w.isAlwaysOnTop() })),
  );
  check(flags.find((f) => f.url.includes('copilot'))?.onTop === true, 'copilot window floats above other apps');

  // Settings: save a key (stand-in AI in tests) and only listen to the call.
  await dash.getByRole('button', { name: 'Settings', exact: true }).click();
  await dash.getByLabel('NVIDIA API key').fill('test-key');
  await dash.getByLabel('NVIDIA API key').press('Enter');
  await dash.getByText('Saved in your Keychain.').first().waitFor();
  check((await dash.getByLabel('NVIDIA API key').inputValue()) === '', 'a saved key is not shown again');
  check((await dash.getByLabel('Live replies provider').inputValue()) === 'nvidia', 'the first key is used for live replies');
  await dash.getByLabel(/Listen to my microphone/).uncheck();
  await dash.getByLabel('About me').fill('I build Shopify stores. A standard store is $900.');
  await dash.getByRole('button', { name: 'Never commit to pricing without approval.' }).click();
  check(
    (await dash.getByLabel('Your rules for every reply').inputValue()).includes('Never commit to pricing without approval.'),
    'a suggested rule can be added to my rules',
  );
  await dash.getByRole('button', { name: 'Test with a picture' }).click();
  await dash.getByText('Works: this model can read pictures.').waitFor();
  check(true, 'the screen-question model can be tested with a picture');
  await sizeWindow('dashboard', 1280, 820);
  await shot('settings-1280');
  check(await fits(dash), 'Settings fits 1280px');

  // Documents: a real PDF read by PDF.js inside the app.
  await dash.getByRole('button', { name: 'Documents' }).click();
  await dash.getByText('No documents yet').waitFor();
  await dash.getByTestId('document-input').setInputFiles(resolve('tests/fixtures/Pricing.pdf'));
  await dash.getByText('1 document added for all clients.').waitFor({ timeout: 30000 });
  check(true, 'a PDF is read and added to the documents');
  await dash.getByLabel('Client question').fill('How much does a custom theme cost?');
  await dash.getByRole('button', { name: 'Check', exact: true }).click();
  await dash.getByText(/A custom Shopify theme costs \$2,500/).waitFor();
  check(true, 'the documents answer a test question');
  check(await fits(dash), 'Documents fits 1280px');
  await shot('documents-1280');

  // Start a session: the recording plays as the client.
  await dash.getByRole('button', { name: 'Home' }).click();
  writeFileSync(callTitles, 'Inbox - Gmail\nZoom Meeting\n');
  await dash.getByText('Zoom call detected.').waitFor({ timeout: 10000 });
  check(true, 'a Zoom call is noticed and offered on Home');
  await dash.getByLabel('Who is the call with?').selectOption('__new__');
  await dash.getByLabel('New client name').fill('Acme Co');
  await dash.getByRole('button', { name: 'Start listening' }).click();
  await dash.getByRole('heading', { name: 'Live with Acme Co' }).waitFor();
  check(true, 'a session starts for a new client');

  const started = Date.now();
  await dash.locator('.client-said').filter({ hasText: /what your country can do for you/i }).waitFor({ timeout: 120000 });
  check(true, `the client's words were heard and transcribed on the computer (${Math.round((Date.now() - started) / 1000)} s incl. model load)`);
  const said = await dash.locator('.client-said').innerText();
  console.log('     heard:', JSON.stringify(said));
  await dash.getByText('Sure, I can have it ready by Friday.').waitFor();
  check(true, 'replies appear automatically on the Live page');
  check(await dash.getByText('From your documents: Pricing.pdf').isVisible(), 'replies say which document they used');

  // The copilot mirrors the session.
  await copilot.getByText('Sure, I can have it ready by Friday.').waitFor();
  check(true, 'the copilot shows the same replies');
  await copilot.getByRole('button', { name: /Suggest now/ }).click();
  await copilot.getByText('Writing…').first().waitFor({ timeout: 5000 }).catch(() => {});
  await copilot.getByText('Sure, I can have it ready by Friday.').waitFor();
  check(true, 'Suggest now from the copilot asks again');
  // An answer can be kept: pinned from the copilot, then put back.
  await copilot.getByRole('button', { name: 'Pin', exact: true }).click();
  await copilot.getByRole('region', { name: 'Pinned answer' }).waitFor();
  check(true, 'an answer can be pinned from the copilot');
  await copilot.getByRole('button', { name: 'Unpin', exact: true }).click();
  await copilot.getByText('Sure, I can have it ready by Friday.').first().waitFor();
  check(true, 'a pinned answer can be put back on screen');
  await copilot.getByRole('button', { name: 'Shorter' }).click();
  await copilot.getByRole('button', { name: 'Shorter' }).waitFor();
  await onScreen(copilot, 'Sure, I can have it ready by Friday.', 'after Shorter');
  check(true, 'replies can be rewritten (Shorter) from the copilot');
  await copilot.getByLabel('Style', { exact: true }).selectOption('professional');
  await onScreen(copilot, 'Sure, I can have it ready by Friday.', 'after the style change');
  check((await dash.getByLabel('Style', { exact: true }).inputValue()) === 'professional', 'the reply style can be switched from the copilot');
  // Read-aloud: the Mac's voice (silent in tests) reads the Short reply; it can be stopped.
  await copilot.getByRole('button', { name: 'Read Short reply aloud' }).click();
  await copilot.getByRole('button', { name: 'Stop reading' }).waitFor();
  check(true, 'a reply can be read aloud from the copilot');
  await copilot.getByRole('button', { name: 'Stop reading' }).click();
  await copilot.getByRole('button', { name: 'Read Short reply aloud' }).waitFor();
  check(true, 'reading aloud can be stopped');
  // The tick box follows the session, which lives in the dashboard: click, then wait for the result.
  await copilot.getByLabel('Hindi meaning').click();
  await copilot.getByText('क्लाइंट पूछ रहे हैं कि आप देश के लिए क्या कर सकते हैं।').waitFor();
  check(true, 'the client\'s words can be shown in Hindi');
  await copilot.getByLabel('Hindi meaning').click();
  await copilot.waitForFunction(() => !document.querySelector('.client-hindi'));
  await copilot.getByRole('button', { name: 'Ask about my screen' }).click();
  await copilot.getByAltText('The screenshot you are about to send').waitFor();
  check(true, 'a screenshot is shown before anything is sent');
  await copilot.getByLabel('Your question').fill('What is on my screen?');
  await copilot.getByRole('button', { name: 'Send', exact: true }).click();
  await copilot.getByText('I can see the red square on my screen now.').waitFor();
  check(await dash.getByText('The screen shows a red square on a white page.').isVisible(), 'a screen question is answered in the copilot and on the Live page');
  await copilot.getByRole('button', { name: 'Close the screen answer' }).click();
  await copilot.getByLabel('Your answer in Hindi or English').fill('हाँ, शुक्रवार तक दे दूंगा');
  await copilot.getByLabel('Your answer in Hindi or English').press('Enter');
  await copilot.getByText('We can deliver it by Friday, with two free revisions.').waitFor();
  check(true, 'a Hindi answer typed in the copilot comes back in English');

  // A spoken Hindi instruction improves the Detailed reply; the replies stay as they were.
  await copilot.getByRole('button', { name: 'Speak an instruction' }).click();
  await copilot.getByText('Listening to you. Mute yourself in the call first.').waitFor();
  check(true, 'the microphone button starts recording, shown clearly');
  await copilot.waitForTimeout(6000); // the recording is 5.5 s long
  const stopped = Date.now();
  await copilot.getByRole('button', { name: 'Stop recording' }).click();
  await copilot.locator('.voice-heard').waitFor({ timeout: 300000 });
  const heard = await copilot.locator('.voice-heard').innerText();
  console.log('     heard:', JSON.stringify(heard), `(${((Date.now() - stopped) / 1000).toFixed(1)} s after Stop, incl. first model load)`);
  check(/technical/i.test(heard) && /module/i.test(heard), 'a Hindi instruction is transcribed on this Mac');
  await copilot.getByText('We should first review the existing Visit module and evaluate whether it can support the required workflow before introducing any new functionality.').waitFor();
  check(true, 'the spoken instruction gives an improved English reply');
  await copilot.getByText('You said · Hindi').waitFor({ timeout: 30000 });
  check(true, 'the spoken language is recognised as Hindi');
  check(await copilot.locator('.replies > .reply-voice:first-child').isVisible(), 'the new reply shows at the top, above the suggested replies');
  await copilot.evaluate(() => document.querySelector('.reply-voice')?.scrollIntoView());
  await shot('copilot-voice');
  check(await copilot.locator('.reply-detailed').getByText('Sure. I can have the first version ready by Friday').isVisible(), 'the suggested replies are not replaced');
  await copilot.getByRole('button', { name: 'Speak an instruction' }).click();
  await copilot.waitForTimeout(3000);
  const again = Date.now();
  await copilot.getByRole('button', { name: 'Stop recording' }).click();
  await copilot.getByText('Understood:', { exact: false }).waitFor({ timeout: 30000 });
  console.log(`     second instruction: words and answer ${((Date.now() - again) / 1000).toFixed(1)} s after Stop`);
  await copilot.getByRole('button', { name: 'Speak an instruction' }).click();
  await copilot.getByText('Listening to you. Mute yourself in the call first.').waitFor();
  await copilot.getByRole('button', { name: 'Cancel' }).click();
  await copilot.waitForFunction(() => !document.querySelector('.reply-voice') && !document.querySelector('.voice-mic-on'));
  check(true, 'a spoken instruction can be cancelled');

  for (const width of [320, 400]) {
    await sizeWindow('copilot', width, 660);
    await copilot.waitForTimeout(200);
    const ok = await fits(copilot);
    if (!ok) {
      console.log('     too wide:', await copilot.evaluate(() => [...document.querySelectorAll('body *')]
        .filter((el) => el.getBoundingClientRect().right > document.documentElement.clientWidth + 1)
        .slice(0, 6).map((el) => `${el.tagName}.${el.className} ${Math.round(el.getBoundingClientRect().right)}`)));
    }
    check(ok, `copilot fits ${width}px without sideways scrolling`);
  }
  await shot('copilot-live');
  for (const width of [900, 1280]) {
    await sizeWindow('dashboard', width, 820);
    await dash.waitForTimeout(200);
    check(await fits(dash), `Live page fits ${width}px without sideways scrolling`);
  }
  await shot('live-1280');

  // The test recording plays once, then the call stays connected but silent (a replay would keep the call "talking").
  console.log(`     client lines from the recording so far: ${await dash.locator('.client-said').filter({ hasText: /what your country can do for you/i }).count()}`);
  // The Zoom call ends: the copilot asks, and the session is ended from there.
  writeFileSync(callTitles, 'Inbox - Gmail\n');
  // Asked only once the call audio and microphone are quiet too (a hidden tab alone is not the end of a call).
  await copilot.getByText('Your Zoom call has ended.', { exact: false }).waitFor({ timeout: 60000 });
  check(true, 'the end of the Zoom call is noticed during the session');
  await copilot.locator('.quiet-prompt').getByRole('button', { name: 'End meeting' }).click();
  await dash.getByRole('heading', { name: 'Session saved' }).waitFor({ timeout: 30000 });
  // The meeting is saved at once; the notes are written in the background and appear a moment later.
  await dash.getByText('First version by Friday').first().waitFor({ timeout: 30000 });
  check(await dash.getByText('First version by Friday').first().isVisible(), 'the summary is shown after the session');
  await dash.getByText('I can have it ready by Friday.').first().waitFor({ timeout: 30000 });
  check(await dash.getByText('I can have it ready by Friday.').isVisible(), 'phrases to practise are shown');
  await dash.getByText('I will: Send the first version').first().waitFor({ timeout: 30000 });
  check(await dash.getByText('I will: Send the first version').isVisible(), 'promises from the call wait for review');
  check(await dash.getByText(/SARTHI did not hear your own voice in this call/).isVisible(), 'coaching explains when your own voice was not heard');
  await shot('saved-1280');
  await dash.getByRole('button', { name: 'Confirm: Send the first version' }).click();
  await dash.getByRole('button', { name: 'Confirm: Send the first version' }).waitFor({ state: 'detached' });
  check(true, 'a promise can be confirmed after the call');
  await dash.getByRole('button', { name: 'Write follow-up email' }).click();
  await dash.getByLabel('Subject').waitFor();
  await dash.waitForFunction(() => document.querySelector('[id$="-subject"]')?.value === "Next steps after today's call");
  await dash.getByLabel('Email', { exact: true }).fill('Hi Sarah,\n\nThanks for today. First version by Friday.\n\nBest,\nBhupinder');
  await dash.getByLabel('Subject').click();
  await dash.getByRole('button', { name: 'Open in Mail' }).click();
  check(true, 'a follow-up email is written on request and can be edited');
  await shot('followup-1280');
  await dash.getByRole('button', { name: 'Done' }).click();

  await dash.getByRole('button', { name: 'Clients', exact: true }).click();
  await dash.getByRole('button', { name: /Acme Co/ }).waitFor();
  check(await dash.getByText(/1 meeting/).isVisible(), 'the client keeps the session');
  await shot('clients-1280');
  await dash.getByRole('button', { name: /Acme Co/ }).click();
  await dash.getByRole('tab', { name: 'Commitments (1 to review)' }).click();
  await dash.getByRole('button', { name: 'Confirm: Budget' }).click();
  await dash.getByRole('tab', { name: 'Commitments', exact: true }).waitFor();
  check(await dash.getByText('I will: Send the first version').isVisible(), 'the confirmed promise is listed as agreed');
  await sizeWindow('dashboard', 900, 820);
  await dash.waitForTimeout(200);
  check(await fits(dash), 'Commitments fits 900px');
  await shot('commitments-900');
  await sizeWindow('dashboard', 1280, 820);
  await dash.getByRole('tab', { name: 'Project' }).click();
  check((await dash.getByLabel('Budget').inputValue()) === '$5,000', 'a confirmed fact fills the project facts');
  await dash.getByRole('tab', { name: /Meetings/ }).click();
  // The email section opens on its own once an email has been written.
  await dash.getByLabel('Email', { exact: true }).waitFor();
  check((await dash.getByLabel('Email', { exact: true }).inputValue()).includes('Bhupinder'), 'the edited email is kept with the meeting');
  await dash.getByRole('button', { name: 'Home', exact: true }).click();
  await dash.getByText('Recent sessions').waitFor();
  check(await dash.getByText('I will: Send the first version').isVisible(), 'open promises are listed on Home');
  check(await dash.getByText(/We talked about the first version of the store\./).isVisible(), 'recent sessions show a one-line summary');
  await dash.waitForTimeout(500);
  await shot('home-1280');
  for (const width of [900, 1280]) {
    await sizeWindow('dashboard', width, 820);
    await dash.waitForTimeout(200);
    check(await fits(dash), `Home fits ${width}px without sideways scrolling`);
  }
  await dash.getByRole('button', { name: 'Analytics', exact: true }).click();
  await dash.getByRole('cell', { name: 'Acme Co' }).waitFor();
  check((await dash.locator('.kpis dt', { hasText: /^Calls$/ }).locator('xpath=following-sibling::dd').innerText()) === '1', 'Analytics counts the saved call');
  check((await dash.locator('.kpis dt', { hasText: 'Promises kept' }).locator('xpath=following-sibling::dd').innerText()) === '0 of 1', 'Analytics counts the confirmed promise');
  await dash.getByLabel('Dates').selectOption('all');
  check(await dash.getByRole('cell', { name: 'Acme Co' }).isVisible(), 'Analytics follows the date filter');
  await shot('analytics-1280');
  for (const width of [900, 1280]) {
    await sizeWindow('dashboard', width, 820);
    await dash.waitForTimeout(200);
    check(await fits(dash), `Analytics fits ${width}px without sideways scrolling`);
  }
  // Projects: a folder is read and indexed, frameworks found, code searchable with file and line.
  await sizeWindow('dashboard', 1280, 820);
  await dash.getByRole('button', { name: 'Projects', exact: true }).click();
  await dash.getByRole('button', { name: 'New project' }).click();
  await dash.getByLabel('Project name').fill('FacilityMate');
  await dash.getByLabel('Client', { exact: true }).selectOption({ label: 'Acme Co' });
  await dash.getByRole('button', { name: 'Create project' }).click();
  await dash.getByRole('button', { name: 'Choose folder' }).click();
  await dash.getByText(/8 files · \d+ code items/).waitFor({ timeout: 30000 });
  check(true, 'a project folder is read and indexed (secrets and vendor left out)');
  check(await dash.getByText(/Acme Co · (Laravel, Flutter|Flutter, Laravel)/).isVisible(), 'Laravel and Flutter are recognised');
  await dash.getByLabel('What to look for').fill('visit controller');
  await dash.getByLabel('What to look for').press('Enter');
  await dash.getByText('app/Http/Controllers/VisitController.php:7').first().waitFor();
  check(true, 'a Laravel controller is found by name, with file and line');
  await dash.getByLabel('What to look for').fill('diffInMinutes');
  await dash.getByLabel('What to look for').press('Enter');
  await dash.getByText('app/Http/Controllers/VisitController.php:18').first().waitFor();
  check(true, 'exact code search finds the line');
  await dash.getByLabel('What to look for').fill('VendorThing');
  await dash.getByLabel('What to look for').press('Enter');
  await dash.getByText('Nothing found in this project’s code.').waitFor();
  check(true, 'dependencies are not indexed');
  await shot('project-1280');
  for (const width of [900, 1280]) {
    await sizeWindow('dashboard', width, 820);
    await dash.waitForTimeout(200);
    check(await fits(dash), `Projects fits ${width}px without sideways scrolling`);
  }
  // Meeting Preparation: a Hindi voice briefing, a generated document, saving, and comparing with the meeting above.
  await sizeWindow('dashboard', 1280, 820);
  await dash.getByRole('button', { name: 'Meeting Preparation', exact: true }).click();
  await dash.getByLabel('Client', { exact: true }).selectOption({ label: 'Acme Co' });
  await dash.getByLabel('Project', { exact: true }).selectOption({ label: 'FacilityMate' });
  check(true, 'the Meeting Preparation page opens for a client and project');
  await dash.getByRole('button', { name: 'Record briefing' }).click();
  await dash.waitForTimeout(6500); // the recording is 5.5 s long
  await dash.getByRole('button', { name: /Stop and transcribe/ }).click();
  await dash.waitForFunction(() => /module/i.test(document.querySelector('#prep-briefing')?.value ?? ''), null, { timeout: 480000 });
  check(true, 'a Hindi briefing is transcribed on this Mac into the preparation briefing');
  await dash.getByLabel('Your briefing').fill('Call with Adrian about the Holiday Porter feature. Explain the backend, discuss location wise scheduling, confirm working hours, and ask about reporting requirements. The first version timeline matters most.');
  await dash.getByRole('button', { name: 'Generate preparation' }).click();
  await dash.waitForFunction(() => (document.querySelector('#prep-agenda')?.value ?? '').includes('first version timeline'), null, { timeout: 30000 });
  check(true, 'a preparation is generated with an agenda');
  check(await dash.getByText('Meeting strategy').isVisible(), 'the preparation shows strategy, expected questions and risks');
  await dash.getByRole('button', { name: 'Save preparation' }).click();
  await dash.getByText(/Saved\. You can reopen it here any time/).waitFor();
  check(true, 'the preparation is saved and listed');
  await dash.getByLabel('Meeting to compare').selectOption({ index: 1 });
  await dash.getByRole('button', { name: 'Compare with this meeting' }).click();
  await dash.getByText('Decisions confirmed in the meeting').waitFor();
  check(await dash.getByText('First version by Friday').isVisible(), 'the outcome shows only decisions from the meeting itself');
  await shot('preparation-1280');
  for (const width of [900, 1280]) {
    await sizeWindow('dashboard', width, 820);
    await dash.waitForTimeout(200);
    check(await fits(dash), `Meeting Preparation fits ${width}px without sideways scrolling`);
  }
  check(errors.length === 0, `no page errors${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`);
} catch (error) {
  // The first lines name the elements a strict-mode locator matched, which is what explains most failures.
  console.log('FAIL', String(error.message ?? error).split('\n').slice(0, 8).join('\n     '));
  failed = true;
  await shot('failure-dashboard').catch(() => {});
  await shot('copilot-failure').catch(() => {});
  console.log('page errors:', errors.slice(0, 5));
} finally {
  await app.close();
}
process.exit(failed ? 1 : 0);
