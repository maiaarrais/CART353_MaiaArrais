// Original procedural café score and foley. No recordings or network requests.
// Audio has its own clock and noise seed so it never changes simulation randomness.
window.createCafeAudio = function ({ muted = false } = {}) {
  let context = null;
  let master, musicBus, effectsBus, machineGain;
  let active = false;
  let visible = true;
  let failed = false;
  let nextBeat = 0;
  let beat = 0;
  let noiseBuffer = null;
  const voices = new Set();
  const lastCue = new Map();
  const rampTargets = new WeakMap();
  const chords = [
    [48, 55, 59, 64],
    [45, 52, 55, 60],
    [50, 57, 60, 65],
    [43, 50, 57, 59]
  ];
  const melody = [
    [67, 71, 64, 69],
    [64, 67, 60, 64],
    [69, 72, 65, 69],
    [67, 71, 62, 67]
  ];
  const frequency = (note) => 440 * 2 ** ((note - 69) / 12);
  const audible = () => context?.state === "running" && active && visible && !muted && !failed;

  function ramp(parameter, value, seconds = 0.06) {
    if (rampTargets.get(parameter) === value) return;
    rampTargets.set(parameter, value);
    const now = context.currentTime;
    parameter.cancelScheduledValues(now);
    parameter.setValueAtTime(parameter.value, now);
    parameter.linearRampToValueAtTime(value, now + seconds);
  }
  function track(source, ...nodes) {
    voices.add(source);
    source.onended = () => {
      voices.delete(source);
      source.disconnect();
      nodes.forEach((node) => node.disconnect());
    };
  }
  function clearVoices() {
    for (const voice of voices) {
      try {
        voice.stop();
      } catch {
        /* Already ended between frames. */
      }
    }
    voices.clear();
    nextBeat = 0;
  }
  function tone(note, at, duration, gain, bus = effectsBus, type = "sine") {
    const source = context.createOscillator();
    const envelope = context.createGain();
    source.type = type;
    source.frequency.setValueAtTime(frequency(note), at);
    envelope.gain.setValueAtTime(0, at);
    envelope.gain.linearRampToValueAtTime(gain, at + (bus === musicBus ? 0.045 : 0.008));
    envelope.gain.exponentialRampToValueAtTime(0.0001, at + duration);
    source.connect(envelope);
    envelope.connect(bus);
    track(source, envelope);
    source.start(at);
    source.stop(at + duration + 0.02);
  }
  function noise(at, duration, gain, cutoff) {
    const source = context.createBufferSource();
    const filter = context.createBiquadFilter();
    const envelope = context.createGain();
    source.buffer = noiseBuffer;
    filter.type = "lowpass";
    filter.frequency.value = cutoff;
    envelope.gain.setValueAtTime(0, at);
    envelope.gain.linearRampToValueAtTime(gain, at + 0.025);
    envelope.gain.exponentialRampToValueAtTime(0.0001, at + duration);
    source.connect(filter);
    filter.connect(envelope);
    envelope.connect(effectsBus);
    track(source, filter, envelope);
    source.start(at);
    source.stop(at + duration + 0.02);
  }
  function unlock() {
    if (failed) return;
    try {
      if (!context) {
        const Audio = window.AudioContext || window.webkitAudioContext;
        if (!Audio) {
          failed = true;
          return;
        }
        context = new Audio();
        master = context.createGain();
        musicBus = context.createGain();
        effectsBus = context.createGain();
        master.gain.value = 0;
        musicBus.gain.value = 0;
        effectsBus.gain.value = 0.38;
        musicBus.connect(master);
        effectsBus.connect(master);
        master.connect(context.destination);
        noiseBuffer = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
        const samples = noiseBuffer.getChannelData(0);
        let seed = 353;
        for (let i = 0; i < samples.length; i++) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          samples[i] = seed / 2147483648 - 1;
        }
        const machine = context.createBufferSource();
        const filter = context.createBiquadFilter();
        machine.buffer = noiseBuffer;
        machine.loop = true;
        filter.type = "lowpass";
        filter.frequency.value = 650;
        machineGain = context.createGain();
        machineGain.gain.value = 0;
        machine.connect(filter);
        filter.connect(machineGain);
        machineGain.connect(effectsBus);
        machine.start();
      }
      // Called from pointer/keyboard input, never from an autoplay timer.
      if (context.state === "suspended") context.resume().catch(() => {});
    } catch {
      failed = true;
      clearVoices();
      if (master) master.gain.value = 0;
    }
  }
  function update(state) {
    active = !!state.active;
    visible = state.visible !== false;
    if (!context || failed) return;
    const enabled = audible();
    ramp(master.gain, enabled ? 0.55 : 0);
    if (!enabled) {
      clearVoices();
      ramp(machineGain.gain, 0);
      return;
    }
    ramp(machineGain.gain, state.brewing ? 0.04 : 0, 0.15);
    const volume = Math.max(0, Math.min(10, Number(state.music) || 0)) / 10;
    ramp(musicBus.gain, volume * 0.5);
    if (!volume) {
      nextBeat = 0;
      return;
    }
    const now = context.currentTime;
    if (!nextBeat || nextBeat < now - 0.2) nextBeat = now + 0.03;
    // Schedule only a fraction of a second ahead, so controls respond quickly.
    while (nextBeat < now + 0.16) {
      const phrase = Math.floor(beat / 8) % chords.length;
      const chord = chords[phrase];
      if (beat % 8 === 0) {
        chord.forEach((note, i) => tone(note, nextBeat + i * 0.04, 2.3, 0.025, musicBus));
      }
      if (beat % 2 === 0) {
        const note = melody[phrase][Math.floor((beat % 8) / 2)];
        tone(note, nextBeat, 1.2, state.liveAct ? 0.045 : 0.032, musicBus);
      }
      if (beat % 4 === 0) tone(chord[0] - 12, nextBeat, 1.4, 0.045, musicBus);
      beat++;
      nextBeat += 0.68 + (beat % 2 ? 0.02 : -0.02);
    }
  }
  function play(kind, delay = 0) {
    if (!audible()) return false;
    const now = context.currentTime;
    if (now - (lastCue.get(kind) ?? -Infinity) < (kind === "door" ? 1.5 : 0.18)) return false;
    lastCue.set(kind, now);
    const at = now + Math.max(0, Math.min(0.6, delay));
    if (kind === "door") {
      tone(79, at, 0.65, 0.045);
      tone(86, at + 0.08, 0.45, 0.018);
    } else if (kind === "cup") {
      tone(84, at, 0.1, 0.032);
      tone(91, at + 0.012, 0.065, 0.012);
    } else if (kind === "order") {
      noise(at, 0.12, 0.028, 1400);
      noise(at + 0.15, 0.1, 0.018, 1200);
    } else if (kind === "brew") {
      noise(at, 0.4, 0.08, 420);
      tone(43, at, 0.25, 0.04, effectsBus, "triangle");
    } else if (kind === "complete") {
      noise(at, 0.12, 0.025, 800);
      tone(67, at + 0.04, 0.18, 0.02);
    } else if (kind === "stock") {
      noise(at, 0.25, 0.07, 1200);
      tone(55, at + 0.08, 0.12, 0.035, effectsBus, "triangle");
    } else return false;
    return true;
  }
  function setMuted(value) {
    muted = !!value;
    if (context) {
      ramp(master.gain, muted ? 0 : active && visible ? 0.55 : 0);
      if (muted) clearVoices();
    }
  }
  return { unlock, update, play, setMuted };
};
