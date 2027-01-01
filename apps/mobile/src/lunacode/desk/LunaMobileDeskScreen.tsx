import { useNavigation, useRoute } from "@react-navigation/native";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { Keyboard, Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView, type WebViewMessageEvent } from "react-native-webview";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { readLunaMobileAuthUrl, useMobileCloudAuth } from "../cloudAuth";
import { LunaMobileDeskTabScreen } from "./LunaMobileDeskTabScreen";
import { buildMobileDeskWebViewUrl } from "./mobileDeskApi";

interface DeskScreenParams {
  readonly env?: string;
  readonly window?: string;
  readonly touch?: "trackpad" | "direct";
}

export function LunaMobileDeskScreen() {
  const navigation = useNavigation();
  const route = useRoute();
  const insets = useSafeAreaInsets();
  const { colors } = useControlTheme();
  const params = (route.params ?? {}) as DeskScreenParams;
  const auth = useMobileCloudAuth();

  const [injectedToken, setInjectedToken] = useState<string | null>(null);
  const [tokenReady, setTokenReady] = useState(false);
  const [webError, setWebError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const webViewRef = useRef<ComponentRef<typeof WebView>>(null);

  const serverUrl = readLunaMobileAuthUrl();
  const hasTargetEnv = Boolean(params.env && params.env.trim().length > 0);
  const iconTint = colors["--color-icon"] ?? colors["--color-foreground"] ?? "#888888";
  const primaryTint = colors["--color-primary-text"] ?? colors["--color-primary"] ?? "#1b4ed8";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Relays native iOS/Android keyboard height into the remote desktop WebView so the remote screen shrinks cleanly above PhoneInputBar with zero occlusion.
  useEffect(() => {
    if (!hasTargetEnv) return;
    const emitHeight = (height: number, duration: number) => {
      const h = Math.max(0, Math.round(height));
      const d = Math.max(0, Math.round(duration));
      webViewRef.current?.injectJavaScript(
        `(function(){window.__lunaKeyboardHeight=${h};document.documentElement&&document.documentElement.style.setProperty("--luna-keyboard-height","${h}px");if(typeof window.__lunaOnNativeKeyboard==="function"){window.__lunaOnNativeKeyboard(${h},${d});}})();true;`,
      );
    };
    const showEvent = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvent = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const subShow = Keyboard.addListener(showEvent, (e) => {
      emitHeight(e.endCoordinates?.height ?? 0, e.duration ?? 250);
    });
    const subHide = Keyboard.addListener(hideEvent, (e) => {
      emitHeight(0, e.duration ?? 220);
    });
    const subChange =
      Platform.OS === "ios"
        ? Keyboard.addListener("keyboardWillChangeFrame", (e) => {
            const h = e.endCoordinates?.height ?? 0;
            if (h > 0) emitHeight(h, e.duration ?? 220);
          })
        : null;
    return () => {
      subShow.remove();
      subHide.remove();
      subChange?.remove();
    };
  }, [hasTargetEnv]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads short-lived auth token in memory for the origin-locked Desk WebView.
  useEffect(() => {
    if (!hasTargetEnv) return;
    let active = true;
    void auth
      .getToken()
      .then((token) => {
        if (active) {
          setInjectedToken(token ?? null);
          setTokenReady(true);
        }
      })
      .catch(() => {
        if (active) {
          setInjectedToken(null);
          setTokenReady(true);
        }
      });
    return () => {
      active = false;
    };
  }, [auth, hasTargetEnv]);

  if (!hasTargetEnv) {
    return (
      <View className="flex-1 bg-screen" style={{ paddingTop: insets.top }}>
        <View className="flex-row items-center justify-between border-b border-border-subtle px-4 py-2.5">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="返回"
            onPress={() => navigation.goBack()}
            className="flex-row items-center gap-1 rounded-full bg-secondary px-3 py-1.5 active:opacity-75"
          >
            <SymbolView name="chevron.left" size={14} tintColor={iconTint} />
            <Text className="text-xs font-t3-medium text-foreground">返回</Text>
          </Pressable>
          <View className="flex-row items-center gap-1.5">
            <SymbolView name="moon" size={14} tintColor={primaryTint} />
            <Text className="text-sm font-t3-semibold text-foreground">远程桌面</Text>
          </View>
          <View className="w-14" />
        </View>
        <LunaMobileDeskTabScreen standalone />
      </View>
    );
  }

  const webViewUrl = serverUrl
    ? buildMobileDeskWebViewUrl({
        serverUrl,
        environmentId: params.env,
        ...(params.window ? { windowId: params.window } : {}),
        touchMode: params.touch ?? "direct",
      })
    : null;

  const allowedOrigin = serverUrl ? new URL(serverUrl).origin : null;
  const safeTop = Math.round(insets.top);
  const safeBottom = Math.round(insets.bottom);
  const tokenScript =
    injectedToken && allowedOrigin
      ? `if (window.location.origin === ${JSON.stringify(allowedOrigin)}) { Object.defineProperty(window, "__lunaMobileDeskToken", { value: ${JSON.stringify(injectedToken)}, configurable: true }); }`
      : "";
  const injectedBeforeLoad = `(function(){window.__lunaNativeBridge=true;window.__lunaKeyboardHeight=0;window.__lunaMobileSafeInsets={top:${safeTop},bottom:${safeBottom}};${tokenScript}function apply(){var root=document.documentElement;if(root){root.style.setProperty("--luna-safe-top","${safeTop}px");root.style.setProperty("--luna-safe-bottom","${safeBottom}px");root.style.setProperty("--luna-keyboard-height","0px");}}apply();document.addEventListener("DOMContentLoaded",apply);window.addEventListener("load",apply);})();true;`;

  const handleMessage = (event: WebViewMessageEvent) => {
    try {
      const data = JSON.parse(event.nativeEvent.data) as { readonly type?: string };
      if (data.type === "desk.close") {
        navigation.goBack();
      }
    } catch {
      // ignore non-JSON messages
    }
  };

  if (!webViewUrl || webError) {
    return (
      <View
        className="flex-1 items-center justify-center gap-4 bg-black px-6"
        style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}
      >
        <SymbolView name="moon" size={32} tintColor="#ffffff" />
        <Text className="text-center text-sm font-t3-medium text-white">
          {webError ?? "未配置自建 LunaCode Connect 服务地址，请先在设置中登录。"}
        </Text>
        <View className="flex-row items-center gap-3">
          {webViewUrl ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setWebError(null);
                setReloadNonce((n) => n + 1);
                void auth
                  .getToken()
                  .then((token) => {
                    setInjectedToken(token ?? null);
                    setTokenReady(true);
                  })
                  .catch(() => {
                    setInjectedToken(null);
                    setTokenReady(true);
                  });
              }}
              className="rounded-full bg-secondary px-4 py-2 active:opacity-80"
            >
              <Text className="text-xs font-t3-medium text-foreground">重试</Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            onPress={() => navigation.goBack()}
            className="rounded-full bg-danger-foreground px-4 py-2 active:opacity-80"
          >
            <Text className="text-xs font-t3-medium text-white">返回</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  return (
    <View className="flex-1 bg-black">
      {tokenReady ? (
        <WebView
          ref={webViewRef}
          key={reloadNonce}
          source={{ uri: webViewUrl }}
          allowsInlineMediaPlayback
          mediaPlaybackRequiresUserAction={false}
          javaScriptEnabled
          domStorageEnabled
          bounces={false}
          scrollEnabled={false}
          overScrollMode="never"
          automaticallyAdjustContentInsets={false}
          contentInsetAdjustmentBehavior="never"
          keyboardDisplayRequiresUserAction={false}
          hideKeyboardAccessoryView
          injectedJavaScriptBeforeContentLoaded={injectedBeforeLoad}
          onMessage={handleMessage}
          onError={(event) => {
            setWebError(`页面加载失败：${event.nativeEvent.description || "网络异常"}`);
          }}
          onHttpError={(event) => {
            if (event.nativeEvent.statusCode >= 400) {
              setWebError(`服务返回 HTTP ${event.nativeEvent.statusCode}`);
            }
          }}
          className="flex-1 bg-black"
        />
      ) : (
        <View className="flex-1 items-center justify-center gap-3 bg-black">
          <SymbolView name="moon" size={28} tintColor="#ffffff" />
          <Text className="text-xs text-white/75">正在准备安全会话…</Text>
        </View>
      )}
    </View>
  );
}
