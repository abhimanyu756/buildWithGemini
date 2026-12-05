// AudioWorkletProcessor: mic Float32 at the context rate -> 16 kHz Int16 LE chunks of ~40 ms.
// Also reports RMS per chunk so the main thread can track when the user last spoke (for latency).
class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.pos = 0; // fractional read position into the incoming stream
    this.acc = 0; // running sum for box-filter downsampling
    this.accN = 0;
    this.out = new Int16Array(640); // 40 ms at 16 kHz
    this.outLen = 0;
    this.sumSq = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.acc += ch[i];
      this.accN++;
      this.pos += 1;
      if (this.pos >= this.ratio) {
        this.pos -= this.ratio;
        const s = Math.max(-1, Math.min(1, this.acc / this.accN));
        this.acc = 0;
        this.accN = 0;
        this.sumSq += s * s;
        this.out[this.outLen++] = s < 0 ? s * 0x8000 : s * 0x7fff;
        if (this.outLen === this.out.length) {
          const rms = Math.sqrt(this.sumSq / this.outLen);
          const buf = this.out.buffer.slice(0);
          this.port.postMessage({ pcm: buf, rms }, [buf]);
          this.outLen = 0;
          this.sumSq = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('capture-processor', CaptureProcessor);
