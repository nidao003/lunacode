import { SelectGroup, SelectGroupLabel, SelectItem } from "../components/ui/select";
import { Badge } from "../components/ui/badge";
import { formatLunaModelDisplayLabel, type LunaModelProviderGroup } from "./lunaModelOptions";

/**
 * Renders `<optgroup>` / `<option>` items for native `<select>` model pickers,
 * grouping by sub-provider and attaching the provider label to each option.
 */
export function LunaNativeModelOptionList({
  groups,
  hasSubProviders,
}: {
  readonly groups: ReadonlyArray<LunaModelProviderGroup>;
  readonly hasSubProviders: boolean;
}) {
  if (!hasSubProviders) {
    return (
      <>
        {groups.flatMap((group) =>
          group.models.map((model) => (
            <option key={model.slug} value={model.slug}>
              {formatLunaModelDisplayLabel(model)}
            </option>
          )),
        )}
      </>
    );
  }

  return (
    <>
      {groups.map((group) => (
        <optgroup
          key={group.label}
          label={
            group.unavailableReason ? `${group.label}（${group.unavailableReason}）` : group.label
          }
        >
          {group.models.map((model) => (
            <option key={model.slug} value={model.slug}>
              {formatLunaModelDisplayLabel(model)}
            </option>
          ))}
        </optgroup>
      ))}
    </>
  );
}

/**
 * Renders grouped `<SelectGroup>` / `<SelectItem>` items for Base UI `<SelectPopup>`,
 * keeping the model name clear and surfacing its upstream provider badge.
 */
export function LunaBaseUiModelSelectItems({
  groups,
  hasSubProviders,
}: {
  readonly groups: ReadonlyArray<LunaModelProviderGroup>;
  readonly hasSubProviders: boolean;
}) {
  if (!hasSubProviders) {
    return (
      <>
        {groups.flatMap((group) =>
          group.models.map((model) => (
            <SelectItem key={model.slug} value={model.slug}>
              <span className="flex min-w-0 items-center justify-between gap-2">
                <span className="truncate font-mono">{model.name}</span>
                {model.isHiddenSelected ? (
                  <Badge size="sm" variant="outline">
                    未开启
                  </Badge>
                ) : null}
              </span>
            </SelectItem>
          )),
        )}
      </>
    );
  }

  return (
    <>
      {groups.map((group) => (
        <SelectGroup key={group.label}>
          <SelectGroupLabel>
            <span className="flex w-full items-center justify-between gap-2">
              <span>{group.label}</span>
              {group.unavailableReason ? (
                <span className="text-3xs font-normal text-warning-foreground">
                  {group.unavailableReason}
                </span>
              ) : null}
            </span>
          </SelectGroupLabel>
          {group.models.map((model) => (
            <SelectItem key={model.slug} value={model.slug}>
              <span className="flex w-full min-w-0 items-center justify-between gap-2">
                <span className="truncate font-mono">{model.name}</span>
                <span className="flex shrink-0 items-center gap-1">
                  {model.isHiddenSelected ? (
                    <Badge size="sm" variant="outline">
                      未开启
                    </Badge>
                  ) : null}
                  {model.providerLabel ? (
                    <span className="rounded bg-muted px-1.5 py-0.5 text-3xs text-muted-foreground">
                      {model.providerLabel}
                    </span>
                  ) : null}
                </span>
              </span>
            </SelectItem>
          ))}
        </SelectGroup>
      ))}
    </>
  );
}
