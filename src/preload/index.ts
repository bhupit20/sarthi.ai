import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { CHANNELS, type SarthiApi } from '../shared/api';

function listen<T>(channel: string, listener: (value: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, value: T) => listener(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const api: SarthiApi = {
  platform: process.platform,
  version: process.env.SARTHI_VERSION ?? '',
  keys: {
    status: () => ipcRenderer.invoke(CHANNELS.keysStatus),
    set: (provider, key) => ipcRenderer.invoke(CHANNELS.keysSet, provider, key),
  },
  ai: {
    start: (id, job, request, settings) => ipcRenderer.send(CHANNELS.aiStart, id, job, request, settings),
    cancel: (id) => ipcRenderer.send(CHANNELS.aiCancel, id),
    warm: (job, settings) => ipcRenderer.send(CHANNELS.aiWarm, job, settings),
    onEvent: (listener) => listen(CHANNELS.aiEvent, listener),
    test: (provider, model, withImage) => ipcRenderer.invoke(CHANNELS.aiTest, provider, model, withImage),
    models: (provider) => ipcRenderer.invoke(CHANNELS.aiModels, provider),
  },
  calls: {
    watch: (enabled) => ipcRenderer.send(CHANNELS.callsWatch, enabled),
    onState: (listener) => listen(CHANNELS.callsState, listener),
    notify: (title, body) => ipcRenderer.send(CHANNELS.callsNotify, title, body),
  },
  projects: {
    pickFolder: () => ipcRenderer.invoke(CHANNELS.projectsPickFolder),
    pickZip: () => ipcRenderer.invoke(CHANNELS.projectsPickZip),
    read: (jobId, source, rules) => ipcRenderer.invoke(CHANNELS.projectsRead, jobId, source, rules),
    onBatch: (listener) => listen(CHANNELS.projectsBatch, listener),
    cancel: (jobId) => ipcRenderer.send(CHANNELS.projectsCancel, jobId),
  },
  github: {
    status: () => ipcRenderer.invoke(CHANNELS.githubStatus),
    setToken: (token) => ipcRenderer.invoke(CHANNELS.githubSetToken, token),
    repos: () => ipcRenderer.invoke(CHANNELS.githubRepos),
    branches: (repo) => ipcRenderer.invoke(CHANNELS.githubBranches, repo),
  },
  speech: {
    say: (text, wordsPerMinute) => ipcRenderer.send(CHANNELS.speechSay, text, wordsPerMinute),
    stop: () => ipcRenderer.send(CHANNELS.speechStop),
    onState: (listener) => listen(CHANNELS.speechState, listener),
  },
  mail: {
    compose: (subject, body) => ipcRenderer.send(CHANNELS.mailCompose, subject, body),
  },
  screen: {
    capture: () => ipcRenderer.invoke(CHANNELS.screenCapture),
  },
  docs: {
    extractText: (name, data) => ipcRenderer.invoke(CHANNELS.docsExtract, name, data),
  },
  copilot: {
    show: () => ipcRenderer.send(CHANNELS.copilotShow),
    hide: () => ipcRenderer.send(CHANNELS.copilotHide),
    toggle: () => ipcRenderer.send(CHANNELS.copilotToggle),
    publish: (state) => ipcRenderer.send(CHANNELS.copilotPublish, state),
    onState: (listener) => listen(CHANNELS.copilotState, listener),
    act: (action) => ipcRenderer.send(CHANNELS.copilotAct, action),
    onAction: (listener) => listen(CHANNELS.copilotAction, listener),
  },
  permissions: {
    status: () => ipcRenderer.invoke(CHANNELS.permStatus),
    requestMicrophone: () => ipcRenderer.invoke(CHANNELS.permMic),
    openSettings: (kind) => ipcRenderer.send(CHANNELS.permOpen, kind),
  },
  onShortcut: (listener) => listen(CHANNELS.shortcut, listener),
  ...(process.env.SARTHI_TEST === '1' ? { test: {
        callAudioUrl: process.env.SARTHI_TEST_CALL_AUDIO ? 'sarthi://app/__test__/call.wav' : undefined,
        voiceAudioUrl: process.env.SARTHI_TEST_VOICE_AUDIO ? 'sarthi://app/__test__/voice.wav' : undefined,
        modelHost: process.env.SARTHI_TEST_MODELS ? 'sarthi://app/__models__/' : undefined,
      } } : {}),
};

contextBridge.exposeInMainWorld('sarthi', api);
