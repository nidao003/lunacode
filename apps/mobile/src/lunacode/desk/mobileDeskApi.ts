import { readLunaMobileAuthUrl } from "../cloudAuth";
import type { MobileDeskDevicesResponse } from "./mobileDeskLogic";

export {
  buildMobileDeskWebViewUrl,
  formatMobileDeskState,
  formatMobileDeskTask,
  type MobileDeskDevice,
  type MobileDeskDevicesResponse,
  type MobileDeskHostState,
  type MobileDeskTaskState,
  type MobileDeskWindow,
  parseDeskDeepLink,
  sortDeskWindowsForAttention,
} from "./mobileDeskLogic";

export async function fetchMobileDeskDevices(token: string): Promise<MobileDeskDevicesResponse> {
  const serverUrl = readLunaMobileAuthUrl();
  if (!serverUrl) {
    throw new Error("未配置自建 LunaCode Connect 服务地址。");
  }
  const res = await fetch(`${serverUrl.replace(/\/+$/u, "")}/api/desk/devices`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(typeof data.message === "string" ? data.message : `请求失败 (${res.status})`);
  }
  return data as unknown as MobileDeskDevicesResponse;
}
