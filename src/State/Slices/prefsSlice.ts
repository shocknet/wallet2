import { PayloadAction, createSlice } from "@reduxjs/toolkit";
import {
  createMigrate,
  persistReducer,
  type PersistMigrate,
  type Storage,
} from "redux-persist";

type FeeOptions = "asap" | "avg" | "eco" | "";
type FiatCurrencyUrl = {
  url: string;
  symbol?: string;
  currency: string;
};

export interface PrefsInterface {
  mempoolUrl: string;
  FiatUnit: FiatCurrencyUrl;
  selected: FeeOptions;
}


const LEGACY_PREFS_STORAGE_KEY = "prefs";
export const prefsPersistKey = "prefs-storage";

const defaultFiatUnit: FiatCurrencyUrl = {
  url: "https://rates.shockwallet.app/v2/prices/BTC-USD/spot",
  symbol: "$",
  currency: "USD",
};

const initialState: PrefsInterface = {
  mempoolUrl: "",
  FiatUnit: defaultFiatUnit,
  selected: "",
};

const migrations = {
  1: (state: PrefsInterface): PrefsInterface => {
    const raw = localStorage.getItem(LEGACY_PREFS_STORAGE_KEY);
    if (!raw) return state;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return state;
    }
    const record = parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : undefined;
    if (!record) return state;
    const nested = record.data;
    const stored = "version" in record && nested && typeof nested === "object" && !Array.isArray(nested)
      ? nested as Record<string, unknown>
      : record;
    const fiatRaw = stored.Fiaturl ?? stored.FiatUnit;
    let fiat = defaultFiatUnit;
    if (fiatRaw && typeof fiatRaw === "object" && !Array.isArray(fiatRaw) && typeof (fiatRaw as { url?: unknown }).url === "string") {
      const fiatRecord = fiatRaw as { url: string; symbol?: unknown; currency?: unknown };
      fiat = {
        url: fiatRecord.url,
        symbol: typeof fiatRecord.symbol === "string" ? fiatRecord.symbol : undefined,
        currency: typeof fiatRecord.currency === "string" ? fiatRecord.currency : "USD",
      };
    }
    const selected = stored.selected === "asap" || stored.selected === "avg" || stored.selected === "eco" || stored.selected === ""
      ? stored.selected
      : "";
    localStorage.removeItem(LEGACY_PREFS_STORAGE_KEY);
    return {
      mempoolUrl: typeof stored.mempoolUrl === "string" ? stored.mempoolUrl : "",
      FiatUnit: fiat,
      selected,
    };
  },
};

const migratePrefs: PersistMigrate = (state, currentVersion) => {
  if (!state) return Promise.resolve(migrations[1](initialState));
  // @ts-expect-error redux-persist typing issue
  return createMigrate(migrations, { debug: false })(state, currentVersion);
};

export const prefsSlice = createSlice({
  name: "prefs",
  initialState,
  reducers: {
    setPrefs: (state, action: PayloadAction<PrefsInterface>) => {
      state.mempoolUrl = action.payload.mempoolUrl;
      state.FiatUnit = action.payload.FiatUnit;
      state.selected = action.payload.selected;
    },
  },
});

export const { setPrefs } = prefsSlice.actions;

export function createPrefsReducer(storage: Storage) {
  return persistReducer(
    {
      key: prefsPersistKey,
      storage,
      version: 1,
      migrate: migratePrefs,
    },
    prefsSlice.reducer,
  );
}
