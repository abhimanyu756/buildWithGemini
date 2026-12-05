import { arrayBufferToBase64 } from './audio-util';

export interface MicChunk { base64: string; rms: number }

/** Microphone capture -> 16 kHz PCM base64 chunks. `enabled` gates sending (mute / push-to-talk). */
export class Mic {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  enabled = false;
  /** Level 0..1 for the UI meter, updated per chunk even when not sending. */
  level = 0;

  constructor(private onChunk: (c: MicChunk) => void) {}

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, noiseSuppression: true, echoCancellation: true, autoGainControl: true },
    });
    this.ctx = new AudioContext();
    await this.ctx.audioWorklet.addModule('/capture-worklet.js');
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ctx, 'capture-processor');
    this.node.port.onmessage = (e: MessageEvent<{ pcm: ArrayBuffer; rms: number }>) => {
      this.level = Math.min(1, e.data.rms * 6);
      if (this.enabled) this.onChunk({ base64: arrayBufferToBase64(e.data.pcm), rms: e.data.rms });
    };
    src.connect(this.node);
    // Not connected to destination: we never play the mic back.
  }

  async stop() {
    this.enabled = false;
    this.node?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    await this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.node = null;
    this.stream = null;
  }
}
