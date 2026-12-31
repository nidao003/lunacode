import { decodeDeskAudioPacket } from "@t3tools/shared/lunaDeskProtocol";

const MAX_BUFFER_DRIFT_SEC = 0.18;

export interface DeskAudioPlayerState {
  readonly enabled: boolean;
  readonly packetsPlayed: number;
  readonly lastSampleRate: number | null;
}

/**
 * Plays incoming "LAU1" 24kHz mono Int16 PCM packets from the desk-audio DataChannel
 * using Web Audio API with simple drift clamping to prevent runaway latency.
 */
export class DeskAudioPlayer {
  private ctx: AudioContext | null = null;
  private enabled = false;
  private nextStartTime = 0;
  private packetsPlayed = 0;
  private lastSampleRate: number | null = null;

  public getState(): DeskAudioPlayerState {
    return {
      enabled: this.enabled,
      packetsPlayed: this.packetsPlayed,
      lastSampleRate: this.lastSampleRate,
    };
  }

  public enable(): void {
    this.enabled = true;
    if (typeof window === "undefined") return;
    const AudioCtx =
      window.AudioContext ??
      (window as { readonly webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume().catch(() => undefined);
    }
    this.nextStartTime = this.ctx.currentTime + 0.04;
  }

  public disable(): void {
    this.enabled = false;
    this.nextStartTime = 0;
    if (this.ctx && this.ctx.state === "running") {
      void this.ctx.suspend().catch(() => undefined);
    }
  }

  public pushPacket(buffer: ArrayBuffer | Uint8Array): boolean {
    if (!this.enabled) return false;
    const packet = decodeDeskAudioPacket(buffer);
    if (!packet || packet.pcmInt16.length === 0) return false;

    this.lastSampleRate = packet.sampleRate;
    const ctx = this.ctx;
    if (!ctx) {
      // Allow headless/unit environments to validate decode & gating logic without AudioContext.
      this.packetsPlayed += 1;
      return true;
    }

    const audioBuffer = ctx.createBuffer(
      packet.channels,
      Math.floor(packet.pcmInt16.length / packet.channels),
      packet.sampleRate,
    );
    const channelData = audioBuffer.getChannelData(0);
    for (let i = 0; i < channelData.length; i += 1) {
      channelData[i] = (packet.pcmInt16[i] ?? 0) / 32_768;
    }

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(ctx.destination);

    const now = ctx.currentTime;
    if (this.nextStartTime < now || this.nextStartTime - now > MAX_BUFFER_DRIFT_SEC) {
      this.nextStartTime = now + 0.04;
    }
    source.start(this.nextStartTime);
    this.nextStartTime += audioBuffer.duration;
    this.packetsPlayed += 1;
    return true;
  }

  public dispose(): void {
    this.enabled = false;
    this.nextStartTime = 0;
    if (this.ctx) {
      void this.ctx.close().catch(() => undefined);
      this.ctx = null;
    }
  }
}
