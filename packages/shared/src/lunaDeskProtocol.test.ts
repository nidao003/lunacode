import { describe, expect, it } from "@effect/vitest";

import {
  computeMultiDisplayBounds,
  computePhoneVirtualDisplaySize,
  createMonotonicSeqGuard,
  decodeDeskAudioPacket,
  decodeDeskFileChunk,
  DESK_DATA_CHANNELS,
  DESK_LIMITS,
  DESK_PROTOCOL_VERSION,
  encodeDeskAudioPacket,
  encodeDeskFileChunk,
  isValidDeskEnvelope,
  mapViewerPointToLogical,
  parseDeskClipboardPayload,
  sanitizeDeskFileName,
  validateDeskSdpWhitelist,
} from "./lunaDeskProtocol.ts";

describe("lunaDeskProtocol", () => {
  it("accepts H.264 video + Opus audio + DataChannel SDP", () => {
    const sdp = [
      "v=0",
      "m=video 9 UDP/TLS/RTP/SAVPF 96 97",
      "a=rtpmap:96 H264/90000",
      "a=rtpmap:97 rtx/90000",
      "m=audio 9 UDP/TLS/RTP/SAVPF 111",
      "a=rtpmap:111 opus/48000/2",
      "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
    ].join("\r\n");
    expect(validateDeskSdpWhitelist(sdp)).toEqual({ ok: true });
  });

  it("rejects disallowed media lines or missing H.264", () => {
    const badKind = "v=0\r\nm=message 9 TCP/MSRP *\r\n";
    expect(validateDeskSdpWhitelist(badKind)).toEqual({
      ok: false,
      reason: "disallowed_media_kind:message",
    });

    const vp8Only = ["v=0", "m=video 9 UDP/TLS/RTP/SAVPF 96", "a=rtpmap:96 VP8/90000"].join("\r\n");
    expect(validateDeskSdpWhitelist(vp8Only)).toEqual({
      ok: false,
      reason: "video_missing_h264",
    });

    const pcmuOnly = [
      "v=0",
      "m=video 9 UDP/TLS/RTP/SAVPF 96",
      "a=rtpmap:96 H264/90000",
      "m=audio 9 UDP/TLS/RTP/SAVPF 0",
      "a=rtpmap:0 PCMU/8000",
    ].join("\r\n");
    expect(validateDeskSdpWhitelist(pcmuOnly)).toEqual({
      ok: false,
      reason: "audio_missing_opus",
    });
  });

  it("sanitizes path traversal and hidden file names", () => {
    expect(sanitizeDeskFileName("../../etc/passwd")).toBe("passwd");
    expect(sanitizeDeskFileName("C:\\Users\\a\\..\\secret.png")).toBe("secret.png");
    expect(sanitizeDeskFileName("..hidden\0file?.txt")).toBe("hiddenfile_.txt");
    expect(sanitizeDeskFileName("../..")).toBe("download.bin");
  });

  it("maps viewer points accurately across letterbox bars and clamps to bounds", () => {
    // 16:9 video (1920x1080) inside a tall 1000x1000 square container => height=562.5, offsetY=218.75
    const center = mapViewerPointToLogical({
      clientX: 500,
      clientY: 500,
      rectLeft: 0,
      rectTop: 0,
      rectWidth: 1000,
      rectHeight: 1000,
      videoWidth: 1920,
      videoHeight: 1080,
      logicalWidth: 1440,
      logicalHeight: 810,
    });
    expect(center.insideContent).toBe(true);
    expect(center.x).toBeCloseTo(720, 4);
    expect(center.y).toBeCloseTo(405, 4);

    // Click inside top letterbox bar should clamp y to 0 and mark insideContent=false
    const topBar = mapViewerPointToLogical({
      clientX: 1000,
      clientY: 50,
      rectLeft: 0,
      rectTop: 0,
      rectWidth: 1000,
      rectHeight: 1000,
      videoWidth: 1920,
      videoHeight: 1080,
      logicalWidth: 1440,
      logicalHeight: 810,
    });
    expect(topBar.insideContent).toBe(false);
    expect(topBar.x).toBeCloseTo(1440, 4);
    expect(topBar.y).toBe(0);
  });

  it("validates signaling envelopes and enforces monotonic seq", () => {
    expect(
      isValidDeskEnvelope({
        v: DESK_PROTOCOL_VERSION,
        type: "sdp.offer",
        session_id: "sess-1",
        seq: 0,
        ts: 123456,
        payload: { sdp: "v=0" },
      }),
    ).toBe(true);
    expect(
      isValidDeskEnvelope({
        v: "desk/999",
        type: "sdp.offer",
        session_id: "sess-1",
        seq: 0,
        ts: 123456,
        payload: {},
      }),
    ).toBe(false);

    const guard = createMonotonicSeqGuard();
    expect(guard.accept(0)).toBe(true);
    expect(guard.accept(0)).toBe(false);
    expect(guard.accept(2)).toBe(true);
    expect(guard.accept(1)).toBe(false);
    expect(guard.current()).toBe(2);
  });

  it("encodes and decodes desk-file binary chunks (LDF1) and rejects corrupted buffers", () => {
    expect(DESK_DATA_CHANNELS.audio).toBe("desk-audio");
    expect(DESK_LIMITS.maxFileTransferBytes).toBe(104_857_600);

    const payload = new Uint8Array([1, 2, 3, 250, 255]);
    const encoded = encodeDeskFileChunk({ transferId: "tx-42", chunkIndex: 7, payload });
    const decoded = decodeDeskFileChunk(encoded);
    expect(decoded).not.toBeNull();
    expect(decoded?.transferId).toBe("tx-42");
    expect(decoded?.chunkIndex).toBe(7);
    expect(Array.from(decoded?.payload ?? [])).toEqual([1, 2, 3, 250, 255]);

    expect(decodeDeskFileChunk(new Uint8Array([0x00, 0x01, 0x02]))).toBeNull();
    const badMagic = encoded.slice();
    badMagic[0] = 0x58;
    expect(decodeDeskFileChunk(badMagic)).toBeNull();
    expect(decodeDeskFileChunk(encoded.subarray(0, 8))).toBeNull();
  });

  it("encodes and decodes desk-audio PCM packets (LAU1) and rejects invalid headers", () => {
    const pcm = new Int16Array([0, 1234, -5678, 32767, -32768]);
    const encoded = encodeDeskAudioPacket({
      sampleRate: DESK_LIMITS.audioSampleRate,
      channels: 1,
      seq: 513,
      flags: 0,
      pcmInt16: pcm,
    });
    const decoded = decodeDeskAudioPacket(encoded);
    expect(decoded).not.toBeNull();
    expect(decoded?.sampleRate).toBe(24_000);
    expect(decoded?.channels).toBe(1);
    expect(decoded?.seq).toBe(513);
    expect(Array.from(decoded?.pcmInt16 ?? [])).toEqual([0, 1234, -5678, 32767, -32768]);

    // Odd PCM payload length rejected
    expect(decodeDeskAudioPacket(encoded.subarray(0, encoded.byteLength - 1))).toBeNull();
    // Wrong magic rejected
    const bad = encoded.slice();
    bad[0] = 0x00;
    expect(decodeDeskAudioPacket(bad)).toBeNull();
  });

  it("parses clipboard envelopes while staying backwards-compatible with plain text", () => {
    expect(parseDeskClipboardPayload("hello world")).toEqual({
      kind: "text",
      text: "hello world",
    });
    expect(parseDeskClipboardPayload(JSON.stringify({ kind: "text", text: "hi" }))).toEqual({
      kind: "text",
      text: "hi",
    });
    expect(
      parseDeskClipboardPayload(
        JSON.stringify({ kind: "image", mimeType: "image/png", base64: "iVBORw0KGgo=" }),
      ),
    ).toEqual({
      kind: "image",
      mimeType: "image/png",
      base64: "iVBORw0KGgo=",
    });
    // Non-envelope JSON falls back to plain text so users can copy JSON snippets safely.
    expect(parseDeskClipboardPayload('{"foo":1}')).toEqual({
      kind: "text",
      text: '{"foo":1}',
    });
  });

  it("computes multi-display union bounds including negative secondary coordinates", () => {
    expect(computeMultiDisplayBounds([])).toEqual({
      minX: 0,
      minY: 0,
      width: 0,
      height: 0,
      displayCount: 0,
    });
    expect(
      computeMultiDisplayBounds([
        {
          id: "main",
          name: "Main",
          x: 0,
          y: 0,
          width: 1920,
          height: 1080,
          scale: 2,
          isPrimary: true,
        },
        {
          id: "left",
          name: "Left",
          x: -1440,
          y: 180,
          width: 1440,
          height: 900,
          scale: 2,
          isPrimary: false,
        },
      ]),
    ).toEqual({
      minX: -1440,
      minY: 0,
      width: 3360,
      height: 1080,
      displayCount: 2,
    });
    expect(
      computeMultiDisplayBounds([
        {
          id: "top",
          name: "Top",
          x: 0,
          y: -1080,
          width: 1920,
          height: 1080,
          scale: 1,
          isPrimary: false,
        },
        { id: "bot", name: "Bot", x: 0, y: 0, width: 1440, height: 900, scale: 2, isPrimary: true },
      ]),
    ).toEqual({
      minX: 0,
      minY: -1080,
      width: 1920,
      height: 1980,
      displayCount: 2,
    });
    expect(DESK_DATA_CHANNELS.thumbs).toBe("desk-thumbs");
    expect(DESK_LIMITS.maxThumbnailBytes).toBe(49_152);
  });

  it("computes even-numbered HiDPI virtual display dimensions matching mobile aspect ratio", () => {
    const portrait = computePhoneVirtualDisplaySize({
      viewportWidth: 402,
      viewportHeight: 874,
    });
    expect(portrait.orientation).toBe("portrait");
    expect(portrait.width % 2).toBe(0);
    expect(portrait.height % 2).toBe(0);
    expect(portrait.width).toBe(520);
    expect(portrait.height).toBeGreaterThan(1000);

    const landscape = computePhoneVirtualDisplaySize({
      viewportWidth: 402,
      viewportHeight: 874,
      orientation: "landscape",
    });
    expect(landscape.orientation).toBe("landscape");
    expect(landscape.width).toBeGreaterThan(landscape.height);
    expect(landscape.width % 2).toBe(0);
    expect(landscape.height % 2).toBe(0);
  });
});
