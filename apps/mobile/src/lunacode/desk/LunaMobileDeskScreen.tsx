import { useNavigation, useRoute } from "@react-navigation/native";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { Keyboard, Platform, Pressable, ScrollView, TextInput, View } from "react-native";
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

const NATIVE_IME_QUICK_KEYS: ReadonlyArray<{
  readonly label: string;
  readonly code: string;
  readonly modifiers?: ReadonlyArray<"ctrl" | "meta">;
}> = [
  { label: "Esc", code: "Escape" },
  { label: "Tab", code: "Tab" },
  { label: "Ctrl+C", code: "KeyC", modifiers: ["ctrl"] },
  { label: "↑", code: "ArrowUp" },
  { label: "↓", code: "ArrowDown" },
  { label: "←", code: "ArrowLeft" },
  { label: "→", code: "ArrowRight" },
  { label: "⌫", code: "Backspace" },
  { label: "↵", code: "Enter" },
];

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
  const [nativeKeyboardHeight, setNativeKeyboardHeight] = useState(0);
  const [nativeImeOpen, setNativeImeOpen] = useState(false);
  const [imeText, setImeText] = useState("");
  const [imeSendEnter, setImeSendEnter] = useState(true);
  const webViewRef = useRef<ComponentRef<typeof WebView>>(null);
  const imeInputRef = useRef<ComponentRef<typeof TextInput>>(null);

  const serverUrl = readLunaMobileAuthUrl();
  const hasTargetEnv = Boolean(params.env && params.env.trim().length > 0);
  const iconTint = colors["--color-icon"] ?? colors["--color-foreground"] ?? "#888888";
  const primaryTint = colors["--color-primary-text"] ?? colors["--color-primary"] ?? "#1b4ed8";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Resizes the native container frame above the iOS/Android keyboard so WKWebView shrinks cleanly above PhoneInputBar with mathematically zero occlusion.
  useEffect(() => {
    if (!hasTargetEnv) return;
    const notifyWebView = (height: number, imeActive: boolean) => {
      webViewRef.current?.injectJavaScript(
        `(function(){window.__lunaKeyboardHeight=${Math.round(height)};window.__lunaNativeImeOpen=${imeActive ? "true" : "false"};if(typeof window.__lunaOnNativeLayout==="function"){window.__lunaOnNativeLayout(${Math.round(height)},${imeActive ? "true" : "false"});}})();true;`,
      );
    };
    const showEvent = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvent = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const subShow = Keyboard.addListener(showEvent, (e) => {
      const h = Math.max(0, Math.round(e.endCoordinates?.height ?? 0));
      setNativeKeyboardHeight(h);
      notifyWebView(h, true);
    });
    const subHide = Keyboard.addListener(hideEvent, () => {
      setNativeKeyboardHeight(0);
      notifyWebView(0, false);
    });
    const subChange =
      Platform.OS === "ios"
        ? Keyboard.addListener("keyboardWillChangeFrame", (e) => {
            const h = Math.max(0, Math.round(e.endCoordinates?.height ?? 0));
            if (h > 0) {
              setNativeKeyboardHeight(h);
              notifyWebView(h, true);
            }
          })
        : null;
    return () => {
      subShow.remove();
      subHide.remove();
      subChange?.remove();
    };
  }, [hasTargetEnv]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Auto-focuses native UIKit TextInput immediately when Sharkode PhoneInputBar opens.
  useEffect(() => {
    if (!nativeImeOpen) return;
    const timer = setTimeout(() => {
      imeInputRef.current?.focus();
    }, 40);
    return () => clearTimeout(timer);
  }, [nativeImeOpen]);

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
  // Note: native container handles keyboard height resizing directly, so __lunaNativeFrameResizes=true prevents CSS double-subtraction.
  const injectedBeforeLoad = `(function(){window.__lunaNativeBridge=true;window.__lunaNativeFrameResizes=true;window.__lunaKeyboardHeight=0;window.__lunaMobileSafeInsets={top:${safeTop},bottom:${safeBottom}};${tokenScript}function apply(){var root=document.documentElement;if(root){root.style.setProperty("--luna-safe-top","${safeTop}px");root.style.setProperty("--luna-safe-bottom","${safeBottom}px");}}apply();document.addEventListener("DOMContentLoaded",apply);window.addEventListener("load",apply);})();true;`;

  const closeNativeIme = (openVirtualPad = false) => {
    Keyboard.dismiss();
    setNativeImeOpen(false);
    webViewRef.current?.injectJavaScript(
      `(function(){if(typeof window.__lunaOnNativeImeClosed==="function"){window.__lunaOnNativeImeClosed(${openVirtualPad ? "true" : "false"});}})();true;`,
    );
  };

  const sendNativeImeText = () => {
    const text = imeText;
    if (!text.trim()) return;
    webViewRef.current?.injectJavaScript(
      `(function(){if(typeof window.__lunaNativeSendText==="function"){window.__lunaNativeSendText(${JSON.stringify(text)},${imeSendEnter ? "true" : "false"});}})();true;`,
    );
    setImeText("");
    imeInputRef.current?.focus();
  };

  const sendNativeQuickKey = (code: string, modifiers?: ReadonlyArray<"ctrl" | "meta">) => {
    webViewRef.current?.injectJavaScript(
      `(function(){if(typeof window.__lunaNativeSendKey==="function"){window.__lunaNativeSendKey(${JSON.stringify(code)},${JSON.stringify(modifiers ?? [])});}})();true;`,
    );
  };

  const handleMessage = (event: WebViewMessageEvent) => {
    try {
      const data = JSON.parse(event.nativeEvent.data) as { readonly type?: string };
      if (data.type === "desk.close") {
        Keyboard.dismiss();
        setNativeImeOpen(false);
        navigation.goBack();
      } else if (data.type === "desk.ime.open") {
        setNativeImeOpen(true);
      } else if (data.type === "desk.ime.close") {
        Keyboard.dismiss();
        setNativeImeOpen(false);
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
    <View className="flex-1 bg-black" style={{ paddingBottom: nativeKeyboardHeight }}>
      <View className="min-h-0 flex-1 bg-black">
        {tokenReady ? (
          <WebView
            ref={webViewRef}
            key={reloadNonce}
            source={{ uri: webViewUrl, headers: { "Cache-Control": "no-cache" } }}
            cacheEnabled={false}
            cacheMode="LOAD_NO_CACHE"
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

      {/* Sharkode-grade 100% Native UIKit PhoneInputBar: sits flush above iOS keyboard while WebView shrinks cleanly above it */}
      {nativeImeOpen ? (
        <View
          className="border-t border-border-subtle bg-card px-2.5 pt-2"
          style={{ paddingBottom: nativeKeyboardHeight > 0 ? 6 : Math.max(insets.bottom, 8) }}
        >
          <ScrollView
            horizontal
            keyboardShouldPersistTaps="always"
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: 6, paddingBottom: 8 }}
          >
            {NATIVE_IME_QUICK_KEYS.map((item) => (
              <Pressable
                key={item.label}
                accessibilityRole="button"
                onPress={() => sendNativeQuickKey(item.code, item.modifiers)}
                className="h-7 items-center justify-center rounded-full border border-border-subtle bg-secondary px-3 active:opacity-75"
              >
                <Text className="text-2xs font-t3-medium text-foreground">{item.label}</Text>
              </Pressable>
            ))}
          </ScrollView>

          <View className="flex-row items-center gap-2">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="收起手机输入法"
              onPress={() => closeNativeIme(false)}
              className="size-10 items-center justify-center rounded-full bg-secondary active:opacity-75"
            >
              <SymbolView name="chevron.down" size={16} tintColor={iconTint} />
            </Pressable>
            <TextInput
              ref={imeInputRef}
              value={imeText}
              onChangeText={setImeText}
              onSubmitEditing={sendNativeImeText}
              submitBehavior="submit"
              returnKeyType="send"
              placeholder="输入到电脑（支持中文与语音听写）"
              placeholderTextColor="#8e8e93"
              className="h-10 flex-1 rounded-full border border-border-subtle bg-screen px-3.5 text-sm text-foreground"
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={imeSendEnter ? "发送后回车：开" : "发送后回车：关"}
              onPress={() => setImeSendEnter((v) => !v)}
              className={`h-10 items-center justify-center rounded-full border px-2.5 active:opacity-75 ${
                imeSendEnter ? "border-primary bg-primary/15" : "border-border-subtle bg-secondary"
              }`}
            >
              <Text
                className={`text-2xs font-t3-semibold ${
                  imeSendEnter ? "text-primary" : "text-foreground-muted"
                }`}
              >
                ↵
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="发送到电脑"
              disabled={!imeText.trim()}
              onPress={sendNativeImeText}
              className="size-10 items-center justify-center rounded-full bg-primary active:opacity-80 disabled:opacity-40"
            >
              <SymbolView name="arrow.up" size={16} tintColor="#ffffff" />
            </Pressable>
          </View>
        </View>
      ) : null}
    </View>
  );
}
