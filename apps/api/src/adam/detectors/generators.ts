/**
 * Names that identify a generator when they appear in a file's metadata.
 *
 * Kept in one place because video containers, audio containers and image
 * headers all carry the same kind of declaration in different fields, and a
 * list that lives in three files becomes three different lists.
 *
 * What a match means, precisely: the file SAYS a particular tool made it.
 * That is a strong claim about the file and a weak one about the content —
 * metadata is trivially editable, so a match is evidence of a declaration,
 * not proof of origin. The detectors phrase it that way.
 */

/** Video generators. Matched case-insensitively against metadata values. */
export const VIDEO_GENERATORS: ReadonlyArray<readonly [string, string]> = [
  ["sora", "OpenAI Sora"],
  ["runway", "Runway"],
  ["gen-2", "Runway Gen-2"],
  ["gen-3", "Runway Gen-3"],
  ["pika labs", "Pika"],
  ["pika.art", "Pika"],
  ["kling", "Kling"],
  ["luma", "Luma Dream Machine"],
  ["dream machine", "Luma Dream Machine"],
  ["veo", "Google Veo"],
  ["haiper", "Haiper"],
  ["hailuo", "Hailuo (MiniMax)"],
  ["minimax", "MiniMax"],
  ["dreamina", "Dreamina"],
  ["stable video", "Stable Video Diffusion"],
  ["animatediff", "AnimateDiff"],
  ["heygen", "HeyGen"],
  ["synthesia", "Synthesia"],
  ["d-id", "D-ID"],
  ["wav2lip", "Wav2Lip"],
  ["deepfacelab", "DeepFaceLab"],
  ["faceswap", "FaceSwap"],
  ["roop", "Roop"],
];

/** Audio and speech synthesis. */
export const AUDIO_GENERATORS: ReadonlyArray<readonly [string, string]> = [
  ["elevenlabs", "ElevenLabs"],
  ["eleven labs", "ElevenLabs"],
  ["play.ht", "PlayHT"],
  ["playht", "PlayHT"],
  ["resemble.ai", "Resemble AI"],
  ["resemble ai", "Resemble AI"],
  ["murf.ai", "Murf"],
  ["wellsaid", "WellSaid Labs"],
  ["respeecher", "Respeecher"],
  ["coqui", "Coqui TTS"],
  ["tortoise", "Tortoise TTS"],
  ["bark", "Bark"],
  ["xtts", "XTTS"],
  ["piper", "Piper TTS"],
  ["azure cognitive", "Azure Speech"],
  ["amazon polly", "Amazon Polly"],
  ["google text-to-speech", "Google TTS"],
  ["suno", "Suno"],
  ["udio", "Udio"],
  ["musicgen", "MusicGen"],
];

/** Editors and muxers. Presence means processed, never means generated. */
export const PROCESSING_MARKERS: ReadonlyArray<readonly [string, string]> = [
  ["lavf", "FFmpeg"],
  ["lavc", "FFmpeg"],
  ["handbrake", "HandBrake"],
  ["adobe premiere", "Adobe Premiere"],
  ["after effects", "Adobe After Effects"],
  ["final cut", "Final Cut Pro"],
  ["davinci", "DaVinci Resolve"],
  ["audacity", "Audacity"],
  ["adobe audition", "Adobe Audition"],
  ["capcut", "CapCut"],
];

/** First match in `list` contained anywhere in `haystack`, case-insensitively. */
export function matchMarker(
  haystack: string,
  list: ReadonlyArray<readonly [string, string]>,
): { needle: string; name: string } | null {
  const lower = haystack.toLowerCase();
  for (const [needle, name] of list) {
    if (lower.includes(needle)) return { needle, name };
  }
  return null;
}
