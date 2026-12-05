/** Per-turn latency: end of user speech (last loud mic chunk) -> first model audio chunk. */
export class LatencyTracker {
  private lastVoiceAt = 0;
  private turnHasAudio = false;
  private toolMs = 0;
  private turnNo = 0;
  private interrupted = false;
  readonly history: number[] = [];

  constructor(private report: (t: { turnNo: number; voiceMs: number | null; toolMs: number | null; interrupted: boolean }) => void) {}

  markUserVoice(rms: number, threshold = 0.02) {
    if (rms >= threshold) this.lastVoiceAt = performance.now();
  }
  /** Push-to-talk release is an exact end-of-speech marker. */
  markUserEnd() {
    this.lastVoiceAt = performance.now();
  }
  addToolTime(ms: number) {
    this.toolMs += ms;
  }
  markInterrupted() {
    this.interrupted = true;
  }
  /** Returns the voice latency when this chunk starts a new turn. */
  markModelAudio(): number | null {
    if (this.turnHasAudio) return null;
    this.turnHasAudio = true;
    if (!this.lastVoiceAt) return null;
    const ms = Math.round(performance.now() - this.lastVoiceAt);
    this.history.push(ms);
    return ms;
  }
  turnComplete() {
    if (!this.turnHasAudio && !this.toolMs) return;
    this.turnNo++;
    const v = this.history.length && this.turnHasAudio ? this.history[this.history.length - 1] : null;
    this.report({ turnNo: this.turnNo, voiceMs: v, toolMs: this.toolMs || null, interrupted: this.interrupted });
    this.turnHasAudio = false;
    this.toolMs = 0;
    this.interrupted = false;
  }
  stats() {
    const s = [...this.history].sort((a, b) => a - b);
    const q = (p: number) => (s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null);
    return { last: this.history.at(-1) ?? null, p50: q(0.5), p95: q(0.95), n: s.length };
  }
}
