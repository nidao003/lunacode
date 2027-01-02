import * as Electron from "electron";

export interface WinDeskHostSessionStartPayload {
  readonly sessionId: string;
  readonly signalWsUrl: string;
  readonly iceServers: ReadonlyArray<RTCIceServer>;
  readonly sourceId: string;
  readonly quality: "smooth" | "balanced" | "crisp";
  readonly geometry: {
    readonly mode: "display" | "window" | "multi";
    readonly logicalWidth: number;
    readonly logicalHeight: number;
    readonly originX: number;
    readonly originY: number;
    readonly displayCount: number;
  };
}

export interface WinDeskHostBridgeApi {
  readonly onSessionStart: (cb: (payload: WinDeskHostSessionStartPayload) => void) => void;
  readonly onSessionStop: (cb: () => void) => void;
  readonly onSwitchSource: (
    cb: (payload: {
      readonly sourceId: string;
      readonly quality: "smooth" | "balanced" | "crisp";
      readonly geometry: WinDeskHostSessionStartPayload["geometry"];
    }) => void,
  ) => void;
  readonly onSendControlJson: (cb: (json: string) => void) => void;
  readonly onSendClipboardJson: (cb: (json: string) => void) => void;
  readonly onSendFileJson: (cb: (json: string) => void) => void;
  readonly onSendThumbnailJson: (cb: (json: string) => void) => void;
  readonly notifyReady: () => void;
  readonly notifyState: (state: string, detail?: string) => void;
  readonly notifyControlMessage: (rawJson: string) => void;
  readonly notifyClipboardMessage: (rawJson: string) => void;
  readonly notifyFileMessage: (payload: {
    readonly isBinary: boolean;
    readonly text?: string;
    readonly bytes?: Uint8Array;
  }) => void;
  readonly notifySessionClosed: (reason: string) => void;
}

const api: WinDeskHostBridgeApi = {
  onSessionStart: (cb) => {
    Electron.ipcRenderer.on("luna:win-desk:start", (_event, payload) => {
      cb(payload as WinDeskHostSessionStartPayload);
    });
  },
  onSessionStop: (cb) => {
    Electron.ipcRenderer.on("luna:win-desk:stop", () => {
      cb();
    });
  },
  onSwitchSource: (cb) => {
    Electron.ipcRenderer.on("luna:win-desk:switch-source", (_event, payload) => {
      cb(
        payload as {
          readonly sourceId: string;
          readonly quality: "smooth" | "balanced" | "crisp";
          readonly geometry: WinDeskHostSessionStartPayload["geometry"];
        },
      );
    });
  },
  onSendControlJson: (cb) => {
    Electron.ipcRenderer.on("luna:win-desk:tx-control", (_event, json) => {
      if (typeof json === "string") cb(json);
    });
  },
  onSendClipboardJson: (cb) => {
    Electron.ipcRenderer.on("luna:win-desk:tx-clipboard", (_event, json) => {
      if (typeof json === "string") cb(json);
    });
  },
  onSendFileJson: (cb) => {
    Electron.ipcRenderer.on("luna:win-desk:tx-file", (_event, json) => {
      if (typeof json === "string") cb(json);
    });
  },
  onSendThumbnailJson: (cb) => {
    Electron.ipcRenderer.on("luna:win-desk:tx-thumb", (_event, json) => {
      if (typeof json === "string") cb(json);
    });
  },
  notifyReady: () => {
    Electron.ipcRenderer.send("luna:win-desk:ready");
  },
  notifyState: (state, detail) => {
    Electron.ipcRenderer.send("luna:win-desk:state", { state, detail });
  },
  notifyControlMessage: (rawJson) => {
    Electron.ipcRenderer.send("luna:win-desk:rx-control", rawJson);
  },
  notifyClipboardMessage: (rawJson) => {
    Electron.ipcRenderer.send("luna:win-desk:rx-clipboard", rawJson);
  },
  notifyFileMessage: (payload) => {
    Electron.ipcRenderer.send("luna:win-desk:rx-file", payload);
  },
  notifySessionClosed: (reason) => {
    Electron.ipcRenderer.send("luna:win-desk:closed", reason);
  },
};

Electron.contextBridge.exposeInMainWorld("lunaWinDeskHostBridge", api);
