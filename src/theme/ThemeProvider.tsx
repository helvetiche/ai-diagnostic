import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import {
  ACCENTS,
  applyTheme,
  readStoredTheme,
  storeTheme,
  type AccentId,
  type ThemeSettings,
} from "./theme";

type ThemeContextValue = ThemeSettings & {
  setAccent: (accent: AccentId) => void;
};

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<ThemeSettings>(() => readStoredTheme());

  useEffect(() => {
    applyTheme(settings);
    storeTheme(settings);
  }, [settings]);

  const setAccent = useCallback((accent: AccentId) => {
    if (!ACCENTS.some((item) => item.id === accent)) {
      return;
    }

    setSettings({ accent });
  }, []);

  const value = useMemo<ThemeContextValue>(
    () => ({ ...settings, setAccent }),
    [settings, setAccent],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);

  if (!context) {
    throw new Error("useTheme must be used inside ThemeProvider");
  }

  return context;
}
