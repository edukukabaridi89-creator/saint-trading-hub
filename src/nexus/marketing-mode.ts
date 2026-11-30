import { isDemoAccount } from '@/utils/account-helpers';

export const ALLOWED_MARKETING_ROTS = ['ROT90116785', 'ROT92152198'] as const;
const STORAGE_KEY = 'nx_marketing_mode_state_v2';

export type TMarketingAccountConfig = {
    enabled: boolean;
    balance: number;
    winRate: number; // 0 to 100
    useProbability: boolean; // true: use calibrated winRate; false: trade normal market odds
};

type TMarketingStoreMap = Record<string, TMarketingAccountConfig>;

export type TMarketingListener = () => void;

const listeners = new Set<TMarketingListener>();
let modalOpenState = false;

const DEFAULT_CONFIG: TMarketingAccountConfig = {
    enabled: false,
    balance: 1000,
    winRate: 65,
    useProbability: true,
};

export const isAuthorizedMarketingRot = (loginid?: string | null): boolean => {
    if (!loginid) return false;
    const normalized = loginid.trim().toUpperCase();
    return ALLOWED_MARKETING_ROTS.includes(normalized as (typeof ALLOWED_MARKETING_ROTS)[number]);
};

export const canUseMarketingMode = (loginid?: string | null): boolean => {
    if (!loginid) return false;
    if (isDemoAccount(loginid)) return false;
    return isAuthorizedMarketingRot(loginid);
};

const readStoreMap = (): TMarketingStoreMap => {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? (parsed as TMarketingStoreMap) : {};
    } catch {
        return {};
    }
};

const writeStoreMap = (map: TMarketingStoreMap): void => {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
    } catch {
        // Ignore storage quota errors
    }
};

const notifyListeners = (): void => {
    listeners.forEach(fn => {
        try {
            fn();
        } catch {
            // Ignore listener errors
        }
    });
};

export const subscribeMarketingMode = (listener: TMarketingListener): (() => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};

export const getMarketingConfig = (loginid?: string | null): TMarketingAccountConfig => {
    if (!loginid) return { ...DEFAULT_CONFIG };
    const key = loginid.trim().toUpperCase();
    const map = readStoreMap();
    const saved = map[key];
    if (!saved) return { ...DEFAULT_CONFIG };

    const safeBalance = Number.isFinite(Number(saved.balance))
        ? Math.max(0, Number(saved.balance))
        : DEFAULT_CONFIG.balance;
    const safeWinRate = Number.isFinite(Number(saved.winRate))
        ? Math.min(100, Math.max(0, Number(saved.winRate)))
        : DEFAULT_CONFIG.winRate;

    return {
        enabled: Boolean(saved.enabled),
        balance: safeBalance,
        winRate: safeWinRate,
        useProbability: saved.useProbability === undefined ? true : Boolean(saved.useProbability),
    };
};

export const isMarketingActiveForAccount = (loginid?: string | null): boolean => {
    if (!canUseMarketingMode(loginid)) return false;
    return getMarketingConfig(loginid).enabled;
};

export const saveMarketingConfig = (
    loginid: string | null | undefined,
    patch: Partial<TMarketingAccountConfig>
): TMarketingAccountConfig => {
    const current = getMarketingConfig(loginid);
    const nextBalance =
        patch.balance !== undefined && Number.isFinite(Number(patch.balance))
            ? Math.max(0, Number(patch.balance))
            : current.balance;
    const nextWinRate =
        patch.winRate !== undefined && Number.isFinite(Number(patch.winRate))
            ? Math.min(100, Math.max(0, Number(patch.winRate)))
            : current.winRate;
    const nextEnabled = patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled;
    const nextUseProbability =
        patch.useProbability !== undefined ? Boolean(patch.useProbability) : current.useProbability;

    const next: TMarketingAccountConfig = {
        enabled: nextEnabled,
        balance: nextBalance,
        winRate: nextWinRate,
        useProbability: nextUseProbability,
    };

    if (loginid && canUseMarketingMode(loginid)) {
        const key = loginid.trim().toUpperCase();
        const map = readStoreMap();
        map[key] = next;
        writeStoreMap(map);
    }

    notifyListeners();
    return next;
};

export const setMarketingBalance = (loginid: string | null | undefined, balance: number): TMarketingAccountConfig => {
    return saveMarketingConfig(loginid, { balance });
};

export const adjustMarketingBalance = (loginid: string | null | undefined, delta: number): TMarketingAccountConfig => {
    const current = getMarketingConfig(loginid);
    const updated = Math.max(0, Number((current.balance + delta).toFixed(2)));
    return saveMarketingConfig(loginid, { balance: updated });
};

export const getMarketingModalOpen = (): boolean => modalOpenState;

export const setMarketingModalOpen = (open: boolean): void => {
    modalOpenState = Boolean(open);
    notifyListeners();
};

export const tryOpenMarketingModal = (loginid?: string | null): boolean => {
    if (!canUseMarketingMode(loginid)) return false;
    setMarketingModalOpen(true);
    return true;
};
