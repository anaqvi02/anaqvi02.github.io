// Sample-and-hold + amplitude quantiser for the 2-bit practice voice.
class BitCrush extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const settings = options.processorOptions || {};
    this.rate = settings.rate ?? 9000;
    this.phase = 0;
    this.hold = 0;
  }
  process(inputs, outputs) {
    const input = inputs[0]?.[0];
    const output = outputs[0][0];
    if (!input) {
      output.fill(0);
      return true;
    }
    const increment = this.rate / sampleRate;
    for (let i = 0; i < output.length; i++) {
      this.phase += increment;
      if (this.phase >= 1) {
        this.phase -= 1;
        const value = input[i];
        this.hold = Math.abs(value) < .025 ? 0 : Math.sign(value) * (Math.abs(value) < .46 ? 1 / 3 : 1);
      }
      output[i] = this.hold;
    }
    return true;
  }
}
registerProcessor('bit-crush', BitCrush);
