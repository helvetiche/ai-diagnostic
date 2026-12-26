export type AccentId =
  | "steel"
  | "jade"
  | "clay"
  | "plum"
  | "teal"
  | "indigo"
  | "violet"
  | "berry"
  | "rose"
  | "amber"
  | "moss"
  | "slate"
  | "forest"
  | "grape"
  | "navy"
  | "crimson"
  | "gold"
  | "ocean"
  | "wine"
  | "orchid";

export type ThemeSettings = {
  accent: AccentId;
};

export const THEME_STORAGE_KEY = "loupe-ai.theme";

export const ACCENTS: {
  id: AccentId;
  label: string;
  swatch: { light: string; dark: string };
}[] = [
  { id: "steel", label: "Steel", swatch: { light: "#3f6284", dark: "#9dbdd8" } },
  { id: "jade", label: "Jade", swatch: { light: "#2f6a52", dark: "#8fc9ab" } },
  { id: "clay", label: "Clay", swatch: { light: "#8a4f36", dark: "#d9a184" } },
  { id: "plum", label: "Plum", swatch: { light: "#6a4d75", dark: "#c3a8cf" } },
  { id: "teal", label: "Teal", swatch: { light: "#1f6b6b", dark: "#8bcbc9" } },
  { id: "indigo", label: "Indigo", swatch: { light: "#47539c", dark: "#b0b9ea" } },
  { id: "violet", label: "Violet", swatch: { light: "#6c4c9b", dark: "#c3aee6" } },
  { id: "berry", label: "Berry", swatch: { light: "#8a3f6f", dark: "#dea6c8" } },
  { id: "rose", label: "Rose", swatch: { light: "#96465c", dark: "#e5a7b8" } },
  { id: "amber", label: "Amber", swatch: { light: "#8a5a0f", dark: "#e0bd7a" } },
  { id: "moss", label: "Moss", swatch: { light: "#55611f", dark: "#bcc98a" } },
  { id: "slate", label: "Slate", swatch: { light: "#4b5768", dark: "#aebccd" } },
  { id: "forest", label: "Forest", swatch: { light: "#1f6b46", dark: "#35a878" } },
  { id: "grape", label: "Grape", swatch: { light: "#63409b", dark: "#a077e3" } },
  { id: "navy", label: "Navy", swatch: { light: "#345a9c", dark: "#5b86d6" } },
  { id: "crimson", label: "Crimson", swatch: { light: "#9b3d45", dark: "#dd6b6b" } },
  { id: "gold", label: "Gold", swatch: { light: "#7d5a10", dark: "#d1a04a" } },
  { id: "ocean", label: "Ocean", swatch: { light: "#1d6472", dark: "#3fa6b8" } },
  { id: "wine", label: "Wine", swatch: { light: "#8a3d61", dark: "#cc6f95" } },
  { id: "orchid", label: "Orchid", swatch: { light: "#8a3f8a", dark: "#d078cf" } },
];

const ACCENT_IDS = new Set<string>(ACCENTS.map((item) => item.id));

export const DEFAULT_THEME: ThemeSettings = { accent: "steel" };

export function readStoredTheme(): ThemeSettings {
  if (typeof window === "undefined") {
    return DEFAULT_THEME;
  }

  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);

    if (!raw) {
      return DEFAULT_THEME;
    }

    const parsed: unknown = JSON.parse(raw);

    if (typeof parsed !== "object" || parsed === null) {
      return DEFAULT_THEME;
    }

    const candidate = parsed as Partial<ThemeSettings>;

    return {
      accent: ACCENT_IDS.has(candidate.accent ?? "")
        ? (candidate.accent as AccentId)
        : DEFAULT_THEME.accent,
    };
  } catch {
    return DEFAULT_THEME;
  }
}

export function storeTheme(settings: ThemeSettings): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Private mode or a locked-down webview. The theme still applies for this session.
  }
}

export function applyTheme(settings: ThemeSettings): void {
  const root = document.documentElement;
  root.classList.add("dark");
  root.dataset.accent = settings.accent;
}
