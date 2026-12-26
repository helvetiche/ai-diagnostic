import {
  ClockIcon,
  DevicesIcon,
  FileTextIcon,
  GaugeIcon,
  GearSixIcon,
  PaletteIcon,
  PlugsConnectedIcon,
  PowerIcon,
  RowsIcon,
  ShieldWarningIcon,
  SlidersIcon,
} from "@phosphor-icons/react";

export type ScreenId =
  | "overview"
  | "processes"
  | "services"
  | "connection"
  | "logs"
  | "power"
  | "reliability"
  | "events"
  | "devices"
  | "configure"
  | "themes";

export type NavChild = {
  id: ScreenId;
  label: string;
  section?: string;
  icon?: typeof GaugeIcon;
};

export type NavItem = {
  id: ScreenId;
  label: string;
  icon: typeof GaugeIcon;
  children?: NavChild[];
};

export const NAV_ITEMS: NavItem[] = [
  { id: "overview", label: "Overview", icon: GaugeIcon },
  { id: "processes", label: "Processes", icon: RowsIcon },
  { id: "services", label: "Services", icon: GearSixIcon },
  { id: "connection", label: "Connection", icon: PlugsConnectedIcon },
  {
    id: "logs",
    label: "Logs",
    icon: FileTextIcon,
    children: [
      { id: "power", label: "Power Logs", icon: PowerIcon },
      { id: "reliability", label: "Reliability records", icon: ShieldWarningIcon },
      { id: "events", label: "Event timeline", icon: ClockIcon },
      { id: "devices", label: "Device with problems", icon: DevicesIcon },
    ],
  },
  { id: "configure", label: "Configure", icon: SlidersIcon },
  { id: "themes", label: "Themes", icon: PaletteIcon },
];
