import { useNavigation } from "@react-navigation/native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { useSelectWorkspaceTab } from "../../features/layout/workspace/useSelectWorkspaceTab";
import { useWorkspaceTabs } from "../../features/layout/workspace/WorkspaceTabsContext";
import { SettingsSection } from "../../features/settings/components/SettingsSection";

export function LunaMobileDeskCard() {
  const navigation = useNavigation();
  const workspace = useWorkspaceTabs();
  const selectTab = useSelectWorkspaceTab();
  const { colors } = useControlTheme();
  const primaryTint = colors["--color-primary-text"] ?? colors["--color-primary"] ?? "#1b4ed8";
  const mutedTint = colors["--color-icon-muted"] ?? colors["--color-foreground-muted"] ?? "#888888";

  const openDesk = () => {
    if (workspace) {
      selectTab("desk");
      return;
    }
    (navigation.navigate as (name: string) => void)("LunaDesk");
  };

  return (
    <SettingsSection
      title="LunaCode · 远程桌面与 AI 窗口接手"
      footer="已加入底部「Desk」标签栏，点按直达设备列表与待审批 AI 窗口；任务审批强制本人确认，无自动批准开关。"
    >
      <Pressable
        accessibilityRole="button"
        onPress={openDesk}
        className="flex-row items-center justify-between gap-3 p-4 active:opacity-75"
      >
        <View className="flex-row items-center gap-3 min-w-0 flex-1">
          <View className="size-9 items-center justify-center rounded-xl bg-update">
            <SymbolView name="desktopcomputer" size={18} tintColor={primaryTint} />
          </View>
          <View className="min-w-0 flex-1 gap-0.5">
            <Text className="text-sm font-t3-medium text-foreground">打开远程桌面控制台</Text>
            <Text className="text-xs text-foreground-muted">
              查看 Mac 在线态、AI 桌面窗口提醒并直达接手
            </Text>
          </View>
        </View>
        <SymbolView name="chevron.right" size={14} tintColor={mutedTint} />
      </Pressable>
    </SettingsSection>
  );
}
