import { useAtomValue } from "@effect/atom-react";
import { connectionRoutes, routeHttpBaseUrl } from "@t3tools/client-runtime/connection";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { openUrl } from "../../platform/native.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { useListBottomPadding } from "../../ui/bottomInsets.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";

export function DeskScreen() {
  const m = useMessages();
  const theme = useTheme();
  const bottomPadding = useListBottomPadding();
  const presentations = [...useAtomValue(environmentPresentations.presentationsAtom).values()];

  const devices = presentations.map((presentation) => {
    const entry = presentation.entry;
    const id = entry.target.environmentId;
    const label = entry.target.label || presentation.serverConfig?.environment.label || id;
    const connected = entry.enabled && presentation.connection.phase === "connected";
    let httpBase: string | null = null;
    for (const route of connectionRoutes(entry)) {
      const candidate = routeHttpBaseUrl(route);
      if (candidate) {
        httpBase = candidate;
        break;
      }
    }
    const deskUrl = httpBase ? `${httpBase.replace(/\/+$/u, "")}/desk` : null;
    return { id, label, connected, deskUrl };
  });

  const onlineCount = devices.filter((device) => device.connected).length;

  return (
    <ScrollPage paddingBottom={bottomPadding}>
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          paddingLeft: 16,
          paddingRight: 16,
          paddingTop: 14,
          paddingBottom: 14,
        }}
        style={{ background: theme.card, cornerRadius: 16 }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <View
            layout={{
              width: 40,
              height: 40,
              alignItems: "center",
              justifyContent: "center",
            }}
            style={{ background: theme.secondary, cornerRadius: 12 }}
          >
            <Icon name="moon" size={18} color={theme.primaryText} />
          </View>
          <View layout={{ gap: 2 }}>
            <Text fontSize={15} color={theme.foreground} numberOfLines={1} iosRenderer="core-text">
              LunaDesk
            </Text>
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <View
                layout={{ width: 8, height: 8 }}
                style={{
                  background: onlineCount > 0 ? theme.done : theme.tertiary,
                  cornerRadius: 4,
                }}
              />
              <Text fontSize={12} color={theme.secondary} numberOfLines={1} iosRenderer="core-text">
                {onlineCount > 0
                  ? m(msg`${{ count: onlineCount }} online`)
                  : m(msg("No online devices"))}
              </Text>
            </View>
          </View>
        </View>
      </View>

      <GroupedSection
        title={m(msg("Controlled devices"))}
        footer={m(
          msg("End-to-end WebRTC remote desktop opens in the browser viewer on this client."),
        )}
      >
        {devices.length === 0 ? (
          <View
            layout={{
              paddingLeft: 16,
              paddingRight: 16,
              paddingTop: 20,
              paddingBottom: 20,
              gap: 6,
            }}
          >
            <Text fontSize={15} color={theme.foreground} numberOfLines={1} iosRenderer="core-text">
              {m(msg("No linked environments"))}
            </Text>
            <Text fontSize={13} color={theme.secondary} numberOfLines={2}>
              {m(msg("Link a Mac host in Settings to launch remote desktop."))}
            </Text>
          </View>
        ) : (
          devices.map((device) => (
            <GroupedRow
              key={device.id}
              icon="desktopcomputer"
              title={device.label}
              detail={device.connected ? m(msg("Online")) : m(msg("Offline"))}
              accessory={device.deskUrl ? "disclosure" : undefined}
              onPress={device.deskUrl ? () => openUrl(device.deskUrl!) : undefined}
            />
          ))
        )}
      </GroupedSection>

      {devices.some((device) => device.deskUrl !== null) ? (
        <View layout={{ paddingTop: 4 }}>
          <Button
            label={m(msg("Open web desk console"))}
            icon="arrow.up.right.square"
            tone="secondary"
            fullWidth
            onPress={() => {
              const first = devices.find((device) => device.deskUrl !== null);
              if (first?.deskUrl) openUrl(first.deskUrl);
            }}
          />
        </View>
      ) : null}
    </ScrollPage>
  );
}
