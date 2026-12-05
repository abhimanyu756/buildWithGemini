import { EndSensitivity, Modality, StartSensitivity, type LiveConnectConfig } from '@google/genai';
import type { Role } from '@saathi/shared';
import { env } from '../config.js';
import { buildSystemPrompt } from '../prompts/system.js';
import { declarationsForRole } from '../tools/index.js';

/** The full Live API session config. Locked into the ephemeral token, and also used by server-side scripts. */
export async function buildLiveConfig(o: { userId: string; role: Role; machineId?: string; lang?: string; resumeHandle?: string; noisy?: boolean }): Promise<LiveConnectConfig> {
  const systemPrompt = await buildSystemPrompt(o);
  return {
    responseModalities: [Modality.AUDIO],
    systemInstruction: { parts: [{ text: systemPrompt }] },
    tools: [{ functionDeclarations: declarationsForRole(o.role) }],
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    sessionResumption: o.resumeHandle ? { handle: o.resumeHandle } : {},
    contextWindowCompression: { slidingWindow: {} },
    // Shop floors are loud: low start sensitivity so machine noise doesn't open a turn.
    realtimeInputConfig: {
      automaticActivityDetection: {
        startOfSpeechSensitivity: o.noisy ? StartSensitivity.START_SENSITIVITY_LOW : StartSensitivity.START_SENSITIVITY_HIGH,
        endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_HIGH,
        silenceDurationMs: 600,
      },
    },
    ...(env.LIVE_VOICE_NAME ? { speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: env.LIVE_VOICE_NAME } } } } : {}),
  };
}
