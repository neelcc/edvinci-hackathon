// The render thread accumulates mono samples into transferable 40 ms PCM frames.
class RecallCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = new ArrayBuffer(1280);
    this.view = new DataView(this.frame);
    this.pos = 0;
    this.phase = 0;
    this.sum = 0;
    this.energy = 0;
  }
  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input) return true;
    for (const value of input) {
      // Integrate fractional sample widths, carrying the remainder across render blocks.
      let remaining = 16000;
      while (remaining > 0) {
        const width = Math.min(remaining, sampleRate - this.phase);
        this.sum += value * width;
        this.phase += width;
        remaining -= width;
        if (this.phase < sampleRate) break;
        this.phase = 0;
        const sample = Math.max(-1, Math.min(1, this.sum / sampleRate));
        this.energy += sample * sample;
        this.view.setInt16(this.pos, Math.round(sample * 32767), true);
        this.sum = 0;

        this.pos += 2;
        if (this.pos === this.frame.byteLength) {
          this.port.postMessage(
            {
              frame: this.frame,
              level: Math.min(1, Math.sqrt(this.energy / 640) * 8),
            },
            [this.frame],
          );
          this.energy = 0;
          this.frame = new ArrayBuffer(1280);
          this.view = new DataView(this.frame);
          this.pos = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor("recall-capture", RecallCapture);
