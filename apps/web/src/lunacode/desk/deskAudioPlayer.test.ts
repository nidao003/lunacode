import { encodeDeskAudioPacket } from "@t3tools/shared/lunaDeskProtocol";
import { describe, expect, it } from "@effect/vitest";

import { DeskAudioPlayer } from "./deskAudioPlayer.ts";

describe("DeskAudioPlayer", () => {
  it("ignores packets while disabled and decodes valid LAU1 packets once enabled", () => {
    const player = new DeskAudioPlayer();
    const packet = encodeDeskAudioPacket({
      sampleRate: 24_000,
      channels: 1,
      seq: 1,
      flags: 0,
      pcmInt16: new Int16Array([0, 1000, -1000, 2000]),
    });

    expect(player.pushPacket(packet)).toBe(false);
    expect(player.getState().packetsPlayed).toBe(0);

    player.enable();
    expect(player.pushPacket(packet)).toBe(true);
    expect(player.getState()).toEqual({
      enabled: true,
      packetsPlayed: 1,
      lastSampleRate: 24_000,
    });

    expect(player.pushPacket(new Uint8Array([0x01, 0x02]))).toBe(false);
    player.disable();
    expect(player.pushPacket(packet)).toBe(false);
    player.dispose();
  });
});
