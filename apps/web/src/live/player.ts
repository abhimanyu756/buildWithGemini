import { base64ToInt16 } from './audio-util';

/** Gapless 24 kHz PCM playback with instant flush on barge-in. */
export class Player {
  private ctx: AudioContext;
  private nextStart = 0;
  private sources = new Set<AudioBufferSourceNode>();
  onIdle?: () => void;

  constructor(private rate = 24000) {
    this.ctx = new AudioContext({ sampleRate: rate });
  }

  get speaking() {
    return this.sources.size > 0;
  }

  async resume() {
    if (this.ctx.state !== 'running') await this.ctx.resume();
  }

  enqueue(b64: string) {
    const pcm = base64ToInt16(b64);
    if (!pcm.length) return;
    const buf = this.ctx.createBuffer(1, pcm.length, this.rate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 0x8000;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.ctx.destination);
    // Small lead so the first chunk isn't clipped.
    this.nextStart = Math.max(this.nextStart, this.ctx.currentTime + 0.03);
    src.start(this.nextStart);
    this.nextStart += buf.duration;
    this.sources.add(src);
    src.onended = () => {
      this.sources.delete(src);
      if (!this.sources.size) this.onIdle?.();
    };
  }

  /** Stop everything now (called on `interrupted` and when the user starts talking in PTT mode). */
  flush() {
    for (const s of this.sources) {
      s.onended = null;
      try { s.stop(); } catch { /* already stopped */ }
    }
    this.sources.clear();
    this.nextStart = 0;
    this.onIdle?.();
  }

  async close() {
    this.flush();
    await this.ctx.close().catch(() => {});
  }
}
