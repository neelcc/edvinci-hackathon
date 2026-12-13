import { origin } from "@/lib/api";
import { path, type Detail, type ServerEvent, type VoiceState } from "./data";

const failures: Record<string, string> = {
  protocol: "Audio was rejected. Check your browser and reconnect.",
  disconnect: "Connection lost. Reconnect to continue with saved turns.",
  OverconstrainedError: "This microphone is unavailable. Choose another input.",
  quota: "Gemini’s voice quota is exhausted. Try later or end for feedback.",
  expired: "This session has expired. End it to review the saved conversation.",
  conflict:
    "Another connection is active or this document changed. Close other tabs and try again shortly.",
  missing: "This session is no longer available.",
  slow: "Your connection is too slow for audio.",
  provider: "The voice service is unavailable. Try reconnecting.",
  storage: "Could not save the latest transcript.",
  reconnect: "The voice connection expired. Reconnect to continue.",
  NotAllowedError:
    "Allow microphone access in your browser settings, then try again.",
  NotFoundError: "No microphone found. Connect one and try again.",
  NotReadableError: "Your microphone is busy or unavailable.",
};
export function voiceError(e: unknown) {
  return e instanceof Error
    ? (failures[e.name] ?? e.message)
    : "Voice connection failed.";
}

export class Voice {
  private ctx?: AudioContext;
  private stream?: MediaStream;
  private source?: MediaStreamAudioSourceNode;
  private capture?: AudioWorkletNode;
  private output?: AnalyserNode;
  private animation = 0;
  private switching = false;
  private socket?: WebSocket;
  private queue = new Set<AudioBufferSourceNode>();
  private next = 0;
  private ready = false;
  private paused = false;
  private disposed = false;
  private draining?: (confirmed: boolean) => void;
  private timer?: number;
  private desired: VoiceState = "listening";
  constructor(
    private state: (s: VoiceState) => void,
    private event: (e: ServerEvent) => void,
    private problem: (message: string) => void,
    private level: (channel: "input" | "output", value: number) => void,
  ) {}
  async open(device: string) {
    if (
      !navigator.mediaDevices?.getUserMedia ||
      !window.AudioContext ||
      !window.AudioWorkletNode ||
      !window.WebSocket
    )
      throw Error("Voice requires HTTPS or localhost and a supported browser.");
    this.state("connecting");
    const ctx = (this.ctx = new AudioContext({ latencyHint: "interactive" }));
    if (ctx.state !== "running") {
      const resume = ctx.resume();
      let timeout: number | undefined;
      try {
        await Promise.race([
          resume,
          new Promise((_, reject) => {
            timeout = window.setTimeout(
              () => reject(Error("Allow audio playback, then try again.")),
              4000,
            );
          }),
        ]);
      } finally {
        window.clearTimeout(timeout);
      }
    }
    if (ctx.state !== "running")
      throw Error("Enable audio playback in your browser and try again.");
    ctx.onstatechange = () => {
      if (!this.disposed && ctx.state !== "running")
        this.fail("Audio was suspended. Reconnect to enable playback.");
    };
    const output = (this.output = ctx.createAnalyser());
    output.fftSize = 1024;
    output.connect(ctx.destination);
    const samples = new Float32Array(output.fftSize);
    const meter = () => {
      if (this.disposed) return;
      if (this.queue.size) {
        output.getFloatTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) sum += sample * sample;
        this.level("output", Math.min(1, Math.sqrt(sum / samples.length) * 7));
      }
      this.animation = requestAnimationFrame(meter);
    };
    await ctx.audioWorklet.addModule("/recall-capture.js");
    if (this.disposed) throw Error("Session closed.");
    const node = (this.capture = new AudioWorkletNode(ctx, "recall-capture", {
      channelCount: 1,
      channelCountMode: "explicit",
    }));
    node.onprocessorerror = () =>
      this.fail("Microphone processing stopped. Reconnect to try again.");
    node.connect(ctx.destination);
    await this.selectDevice(device);
    if (this.disposed) throw Error("Session closed.");
    meter();
    node.port.onmessage = ({ data: { frame, level } }) => {
      if (
        !this.ready ||
        this.paused ||
        this.socket?.readyState !== WebSocket.OPEN
      )
        return;
      if (this.socket.bufferedAmount > 32000) return this.fail(failures.slow);
      this.level("input", level);
      this.socket.send(frame);
    };
  }
  async selectDevice(device: string) {
    if (!this.capture || !this.ctx || this.switching || this.disposed) return;
    this.switching = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          ...(device ? { deviceId: { exact: device } } : {}),
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      if (this.disposed || this.draining) {
        stream.getTracks().forEach((t) => t.stop());
        throw Error("Session closed.");
      }
      let source: MediaStreamAudioSourceNode;
      try {
        source = this.ctx.createMediaStreamSource(stream);
        stream.getAudioTracks()[0].enabled = !this.paused;
        source.connect(this.capture);
      } catch (error) {
        stream.getTracks().forEach((t) => t.stop());
        throw error;
      }
      this.source?.disconnect();
      this.stream?.getTracks().forEach((t) => t.stop());
      this.source = source;
      this.stream = stream;
      stream.getAudioTracks()[0].onended = () =>
        this.fail(
          "The microphone disconnected. Check your device and reconnect.",
        );
    } finally {
      this.switching = false;
    }
  }
  join(s: Detail) {
    if (this.disposed || this.socket) return;
    const url = new URL(path(s.documentId, s.id) + "/live", origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const ws = (this.socket = new WebSocket(url));
    ws.binaryType = "arraybuffer";
    this.timer = window.setTimeout(
      () => this.fail("Connection timed out. Try reconnecting."),
      25000,
    );
    ws.onclose = () =>
      this.fail("Connection lost. Reconnect to continue with saved turns.");
    ws.onerror = () =>
      this.fail("Could not connect. Check your session and network.");
    ws.onmessage = ({ data }) => {
      if (this.disposed) return;
      if (data instanceof ArrayBuffer) {
        if (this.ready) this.play(data);
        return;
      }
      let msg: ServerEvent;
      try {
        msg = JSON.parse(data);
      } catch {
        return this.fail("Invalid voice message. Reconnect to continue.");
      }
      this.event(msg);
      switch (msg.type) {
        case "error":
          return this.fail(failures[msg.code] ?? "Voice session disconnected.");
        case "stopped":
          this.draining?.(true);
          return;
        case "ready":
          window.clearTimeout(this.timer);
          this.ready = true;
          this.desired = "listening";
          break;
        case "interrupted":
          this.clearAudio();
          this.desired = "listening";
          break;
        case "thinking":
          this.desired = "thinking";
          break;
        case "listening":
          this.desired = "listening";
          break;
        case "turn":
          if (msg.turn.role === "student")
            this.desired = msg.turn.partial ? "listening" : "thinking";
          break;
      }
      if (!this.queue.size && this.ready) this.state(this.desired);
    };
  }
  private play(data: ArrayBuffer) {
    const ctx = this.ctx!;
    if (!data.byteLength || data.byteLength % 2)
      return this.fail(failures.protocol);
    if (
      this.next - ctx.currentTime + data.byteLength / 48000 > 8 ||
      this.queue.size >= 400
    )
      return this.fail(failures.slow);
    const bytes = new DataView(data);
    const audio = ctx.createBuffer(1, data.byteLength / 2, 24000);
    const samples = audio.getChannelData(0);
    for (let i = 0; i < samples.length; i++)
      samples[i] = bytes.getInt16(i * 2, true) / 32768;
    const source = ctx.createBufferSource();
    source.buffer = audio;
    source.connect(this.output!);
    this.next = Math.max(
      ctx.currentTime + (this.queue.size ? 0 : 0.045),
      this.next,
    );
    source.start(this.next);
    this.next += audio.duration;
    this.queue.add(source);
    if (this.queue.size === 1) this.state("speaking");
    source.onended = () => {
      this.queue.delete(source);
      source.disconnect();
      if (!this.queue.size && this.ready) {
        this.level("output", 0);
        this.state(this.desired);
      }
    };
  }
  private clearAudio() {
    for (const s of this.queue) {
      s.onended = null;
      s.stop();
      s.disconnect();
    }
    this.queue.clear();
    this.level("output", 0);
    this.next = 0;
  }
  mute(value: boolean) {
    this.paused = value;
    if (value) this.level("input", 0);
    this.stream?.getAudioTracks().forEach((t) => (t.enabled = !value));
    if (value && this.socket?.readyState === WebSocket.OPEN)
      this.socket.send(JSON.stringify({ type: "mute" }));
  }
  private fail(message: string) {
    if (this.disposed) return;
    if (this.draining) {
      this.draining(false);
      return;
    }
    this.close();
    this.state("offline");
    this.problem(message);
  }
  async end() {
    this.ready = false;
    this.clearAudio();
    this.stream?.getTracks().forEach((t) => t.stop());
    const ws = this.socket;
    if (ws?.readyState === WebSocket.OPEN) {
      const confirmed = await new Promise<boolean>((resolve) => {
        this.draining = resolve;
        window.clearTimeout(this.timer);
        this.timer = window.setTimeout(() => resolve(false), 4000);
        ws.send(JSON.stringify({ type: "stop" }));
      });
      if (!confirmed) {
        this.close();
        throw Error(
          "Could not confirm the final transcript. Check your network and end again to review saved turns.",
        );
      }
    }
    this.close();
  }
  close() {
    if (this.disposed) return;
    this.disposed = true;
    this.ready = false;
    this.draining?.(false);
    window.clearTimeout(this.timer);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.clearAudio();
    cancelAnimationFrame(this.animation);
    this.level("input", 0);
    this.source?.disconnect();
    this.capture?.port.close();
    this.capture?.disconnect();
    this.output?.disconnect();
    this.socket?.close();
    void this.ctx?.close();
  }
}
