// An audio tap for speech to text: the voice it is given, resampled to 16 kHz mono (linear
// interpolation), posted to the page in 100 ms pieces. It outputs silence.
class DexSpeechTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = sampleRate / 16000;
    this.t = 0;
    this.last = 0;
    this.out = new Float32Array(1600);
    this.n = 0;
  }

  process(inputs) {
    const x = inputs[0] && inputs[0][0];
    if (!x || !x.length) return true;
    const len = x.length;
    // positions are in this block's samples; -1 is the last sample of the block before
    while (this.t <= len - 1) {
      const i = Math.floor(this.t);
      const f = this.t - i;
      const a = i < 0 ? this.last : x[i];
      const b = x[i + 1] ?? a;
      this.out[this.n++] = a + (b - a) * f;
      if (this.n === this.out.length) {
        this.port.postMessage(this.out, [this.out.buffer]);
        this.out = new Float32Array(1600);
        this.n = 0;
      }
      this.t += this.step;
    }
    this.t -= len;
    this.last = x[len - 1];
    return true;
  }
}

registerProcessor('dex-speech-tap', DexSpeechTap);
