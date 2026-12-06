/**
 * The only door into the lab sonification from the page (#203 WS D). `main.ts` imports this lazily
 * and only under `?audio=1`, so the default boot fetches none of `src/audio/` (#281).
 */
import { LabAudio } from './lab-audio';
import { initLabAudioBadge } from './lab-audio-badge';

export function startLabAudio(startUnmuted: boolean): LabAudio {
  const labAudio = new LabAudio({ startUnmuted });
  window.labAudio = labAudio;
  initLabAudioBadge(labAudio);
  return labAudio;
}
