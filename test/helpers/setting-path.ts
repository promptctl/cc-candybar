import {
  isSubmenu,
  PLACE,
  SUBMENUS,
  TAB_LABEL,
  type Place,
} from "../../src/config/menu-places";
import { accordionOf } from "../../src/config/settings-menu";
import { SETTINGS_NS } from "../../src/config/reserved-names";
import type { SettingName } from "../../src/config/setting-projections";

// A test exercising a setting follows the current declarations to reach it.
function pathTo(
  place: Place,
): { key: string; member: string; label: string }[] {
  if (!isSubmenu(place))
    return [
      { key: `${SETTINGS_NS}tab`, member: place, label: TAB_LABEL[place] },
    ];
  const { beside, trigger } = SUBMENUS[place];
  return [
    ...pathTo(PLACE[beside]),
    { key: pickerKey(beside), member: place, label: trigger },
  ];
}

export const settingPath = (name: SettingName) => pathTo(PLACE[name]);

export const pickerKey = (name: SettingName) => accordionOf(PLACE[name]);
