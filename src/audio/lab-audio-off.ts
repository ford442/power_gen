/**
 * `window.labAudio` when `?audio=1` is not set (#203 WS D, #281).
 *
 * The real `LabAudio` (graph, mapping, ~30 kB of source) is a lazy chunk fetched only under
 * `?audio=1`. The agent hook must still exist on every boot and say "disabled, never started,
 * muted" — e2e/app.spec.js asserts exactly that — so this is the same surface, doing nothing.
 */
import type { LabAudio } from './lab-audio';

/** The part of `LabAudio` the page and agents may call: the real class and the stub both have it. */
export type LabAudioHook = Pick<LabAudio,
  'enabled' | 'started' | 'muted' | 'start' | 'setMuted' | 'toggleMuted' | 'suspend' | 'resume'
  | 'createRecordingTap' | 'releaseRecordingTap' | 'click' | 'snapshot' | 'destroy'>;

export function offLabAudio(): LabAudioHook {
  return {
    enabled: false,
    started: false,
    muted: true,
    start: async () => {},
    setMuted: () => {},
    toggleMuted: () => true,
    suspend: async () => {},
    resume: async () => {},
    createRecordingTap: () => null,
    releaseRecordingTap: () => {},
    click: () => {},
    snapshot: null,
    destroy: () => {}
  };
}
