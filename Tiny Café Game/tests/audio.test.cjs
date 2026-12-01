const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "..", "audio.js"), "utf8");

function audioHarness({ supported = true, broken = false, muted = false } = {}) {
  const nodes = [];
  let created = 0,
    context;
  const parameter = () => ({
    value: 0,
    events: [],
    cancelScheduledValues() {},
    setValueAtTime(value, at) {
      this.value = value;
      this.events.push([value, at]);
    },
    linearRampToValueAtTime(value, at) {
      this.value = value;
      this.events.push([value, at]);
    },
    exponentialRampToValueAtTime(value, at) {
      assert(value > 0);
      this.value = value;
      this.events.push([value, at]);
    }
  });
  const node = (type) => {
    const result = {
      type,
      gain: parameter(),
      frequency: parameter(),
      connected: [],
      stops: [],
      connect(target) {
        this.connected.push(target);
      },
      disconnect() {
        this.disconnected = true;
      },
      start(at = 0) {
        this.started = at;
      },
      stop(at) {
        this.stops.push(at);
      }
    };
    nodes.push(result);
    return result;
  };
  class AudioContext {
    currentTime = 0;
    sampleRate = 100;
    state = "suspended";
    destination = {};
    constructor() {
      created++;
      if (broken) throw Error("Device unavailable");
      context = this;
    }
    createGain() {
      return node("gain");
    }
    createOscillator() {
      return node("oscillator");
    }
    createBufferSource() {
      return node("buffer");
    }
    createBiquadFilter() {
      return node("filter");
    }
    createBuffer(channels, length) {
      const data = new Float32Array(length);
      return { getChannelData: () => data };
    }
    resume() {
      this.state = "running";
      return Promise.resolve();
    }
  }
  const sandbox = { window: supported ? { AudioContext } : {}, Math, Float32Array };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  const sound = sandbox.window.createCafeAudio({ muted });
  const sources = () => nodes.filter((n) => n.started !== undefined);
  return { sound, nodes, sources, created: () => created, context: () => context };
}
const live = { active: true, visible: true, music: 3, brewing: true };

test("audio stays uncreated until a gesture unlocks it, then reuses one context", () => {
  const h = audioHarness();
  h.sound.update(live);
  assert.equal(h.sound.play("door"), false);
  assert.equal(h.created(), 0);
  h.sound.unlock();
  h.sound.unlock();
  assert.equal(h.created(), 1);
  h.sound.update(live);
  assert.equal(h.sound.play("door"), true);
  assert.equal(h.nodes[0].gain.value, 0.55);
});

test("mute, pause and hidden tabs silence and cancel queued sounds", () => {
  for (const state of [{ active: false }, { ...live, visible: false }, null]) {
    const h = audioHarness();
    h.sound.unlock();
    h.sound.update(live);
    h.sound.play("cup", 0.48);
    const scheduled = h.sources().filter((n) => !n.loop);
    assert(scheduled.length > 0);
    if (state) h.sound.update(state);
    else h.sound.setMuted(true);
    assert.equal(h.nodes[0].gain.value, 0);
    assert(
      scheduled.every((n) => n.stops.includes(undefined)),
      "scheduled notes and clinks are stopped"
    );
    assert.equal(h.sound.play("door"), false);
    h.sound.setMuted(false);
    h.sound.update(live);
    assert.equal(h.nodes[0].gain.value, 0.55);
  }
});

test("music volume changes only the music bus and event bursts are limited", () => {
  const h = audioHarness();
  h.sound.unlock();
  h.sound.update({ ...live, music: 0 });
  assert.equal(h.nodes[1].gain.value, 0);
  assert.equal(h.sound.play("door"), true, "effects remain audible with music off");
  const count = h.sources().length;
  assert.equal(h.sound.play("door"), false);
  assert.equal(h.sources().length, count);
  h.context().currentTime = 2;
  assert.equal(h.sound.play("door"), true);
  h.sound.update({ ...live, music: 10 });
  assert.equal(h.nodes[1].gain.value, 0.5);
  const notes = h.sources().length;
  h.sound.update({ ...live, music: 10 });
  assert.equal(h.sources().length, notes, "one frame cannot schedule the same beat twice");
});

test("short cup transients release their audio connections", () => {
  const h = audioHarness();
  h.sound.unlock();
  h.sound.update({ ...live, music: 0 });
  h.context().currentTime = 4;
  h.sound.play("cup", 0.48);
  const cup = h.sources().filter((n) => n.type === "sine");
  assert.equal(cup[0].started, 4.48);
  assert.equal(cup[1].started, 4.492);
  cup.forEach((n) => n.onended());
  assert(cup.every((n) => n.disconnected));
});

test("unsupported or unavailable audio devices leave the game usable", () => {
  for (const options of [{ supported: false }, { broken: true }, { muted: true }]) {
    const h = audioHarness(options);
    assert.doesNotThrow(() => {
      h.sound.unlock();
      h.sound.update(live);
      h.sound.setMuted(true);
    });
    assert.equal(h.sound.play("door"), false);
  }
});
