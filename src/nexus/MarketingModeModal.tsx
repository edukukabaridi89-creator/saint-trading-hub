import React, { useEffect, useState } from 'react';
import {
    canUseMarketingMode,
    getMarketingConfig,
    getMarketingModalOpen,
    saveMarketingConfig,
    setMarketingModalOpen,
    subscribeMarketingMode,
} from './marketing-mode';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';

export const MarketingModeModal: React.FC = () => {
    const { activeLoginid } = useApiBase();
    const { client } = useStore() ?? {};

    const [, forceTick] = useState(0);
    useEffect(() => {
        return subscribeMarketingMode(() => forceTick(t => t + 1));
    }, []);

    const isOpen = getMarketingModalOpen();
    const allowed = canUseMarketingMode(activeLoginid);
    const config = getMarketingConfig(activeLoginid);

    const [balanceInput, setBalanceInput] = useState<string>(String(config.balance));
    const [winRateInput, setWinRateInput] = useState<number>(config.winRate);
    const [useProbabilityInput, setUseProbabilityInput] = useState<boolean>(config.useProbability);
    const [enabledInput, setEnabledInput] = useState<boolean>(config.enabled);

    useEffect(() => {
        if (isOpen && activeLoginid) {
            const latest = getMarketingConfig(activeLoginid);
            setBalanceInput(String(latest.balance));
            setWinRateInput(latest.winRate);
            setUseProbabilityInput(latest.useProbability);
            setEnabledInput(true);
        }
    }, [isOpen, activeLoginid]);

    if (!isOpen || !allowed || !activeLoginid) return null;

    const handleClose = () => setMarketingModalOpen(false);

    const handleApply = (e: React.FormEvent) => {
        e.preventDefault();
        const parsedBalance = Number(balanceInput);
        const cleanBalance = Number.isFinite(parsedBalance) && parsedBalance >= 0 ? parsedBalance : 0;
        const cleanWinRate = Math.min(100, Math.max(0, Number(winRateInput) || 0));

        const saved = saveMarketingConfig(activeLoginid, {
            enabled: enabledInput,
            balance: cleanBalance,
            winRate: cleanWinRate,
            useProbability: useProbabilityInput,
        });

        if (client && saved.enabled) {
            client.setBalance(saved.balance.toFixed(2));
        }

        setMarketingModalOpen(false);
    };

    const handleDisable = () => {
        saveMarketingConfig(activeLoginid, { enabled: false });
        setEnabledInput(false);
        client?.checkAndRegenerateWebSocket?.();
        setMarketingModalOpen(false);
    };

    return (
        <div
            role='dialog'
            aria-modal='true'
            aria-label='Account Calibration'
            onClick={handleClose}
            style={{
                position: 'fixed',
                inset: 0,
                zIndex: 99999,
                backgroundColor: 'rgba(0, 0, 0, 0.65)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '16px',
            }}
        >
            <div
                onClick={e => e.stopPropagation()}
                style={{
                    width: '100%',
                    maxWidth: '380px',
                    backgroundColor: '#14171f',
                    color: '#f5f7fa',
                    border: '1px solid rgba(255, 255, 255, 0.14)',
                    borderRadius: '12px',
                    padding: '20px',
                    boxShadow: '0 20px 50px rgba(0, 0, 0, 0.5)',
                }}
            >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
                    <strong style={{ fontSize: '15px' }}>Real Account Calibration ({activeLoginid})</strong>
                    <button
                        type='button'
                        onClick={handleClose}
                        aria-label='Close'
                        style={{
                            background: 'transparent',
                            border: 'none',
                            color: '#aab2c0',
                            fontSize: '18px',
                            cursor: 'pointer',
                            lineHeight: 1,
                        }}
                    >
                        ×
                    </button>
                </div>

                <form onSubmit={handleApply} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                    <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '13px' }}>
                        <span>Active Override</span>
                        <input
                            type='checkbox'
                            checked={enabledInput}
                            onChange={e => setEnabledInput(e.target.checked)}
                        />
                    </label>

                    <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '13px' }}>
                        <span>Probability Control ({useProbabilityInput ? 'ON' : 'OFF'})</span>
                        <input
                            type='checkbox'
                            checked={useProbabilityInput}
                            onChange={e => setUseProbabilityInput(e.target.checked)}
                        />
                    </label>

                    <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px' }}>
                        <span>Real Balance (USD)</span>
                        <input
                            type='number'
                            step='0.01'
                            min='0'
                            value={balanceInput}
                            onChange={e => setBalanceInput(e.target.value)}
                            style={{
                                width: '100%',
                                padding: '9px 10px',
                                borderRadius: '8px',
                                border: '1px solid rgba(255, 255, 255, 0.18)',
                                backgroundColor: '#0c0e14',
                                color: '#ffffff',
                                fontSize: '14px',
                            }}
                        />
                    </label>

                    <div
                        style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '6px',
                            fontSize: '13px',
                            opacity: useProbabilityInput ? 1 : 0.5,
                        }}
                    >
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                            <span>Profitability / Win Rate</span>
                            <strong>{winRateInput}%</strong>
                        </div>
                        <input
                            type='range'
                            min={0}
                            max={100}
                            step={1}
                            disabled={!useProbabilityInput}
                            value={winRateInput}
                            onChange={e => setWinRateInput(Number(e.target.value))}
                            style={{ width: '100%', cursor: useProbabilityInput ? 'pointer' : 'not-allowed' }}
                        />
                    </div>

                    <div style={{ display: 'flex', gap: '8px', marginTop: '4px' }}>
                        <button
                            type='button'
                            onClick={handleDisable}
                            style={{
                                flex: 1,
                                padding: '9px 12px',
                                borderRadius: '8px',
                                border: '1px solid rgba(255, 255, 255, 0.18)',
                                backgroundColor: 'transparent',
                                color: '#d0d7e2',
                                cursor: 'pointer',
                                fontSize: '13px',
                            }}
                        >
                            Disable
                        </button>
                        <button
                            type='submit'
                            style={{
                                flex: 2,
                                padding: '9px 12px',
                                borderRadius: '8px',
                                border: 'none',
                                backgroundColor: '#ff444f',
                                color: '#ffffff',
                                fontWeight: 600,
                                cursor: 'pointer',
                                fontSize: '13px',
                            }}
                        >
                            Apply
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
};
```[cite: 34]

---

### 3. `src/components/layout/app-logo/index.tsx`

```tsx
import { useRef } from 'react';
import { localize } from '@deriv-com/translations';
import { useApiBase } from '@/hooks/useApiBase';
import { tryOpenMarketingModal } from '@/nexus/marketing-mode';
import { LogoMark } from './LogoMark';
import './app-logo.scss';

const LONG_PRESS_MS = 600;

export const AppLogo = () => {
    const { activeLoginid } = useApiBase();
    const timerRef = useRef<number | null>(null);
    const longPressTriggeredRef = useRef(false);

    const clearPressTimer = () => {
        if (timerRef.current !== null) {
            window.clearTimeout(timerRef.current);
            timerRef.current = null;
        }
    };

    const handlePressStart = () => {
        longPressTriggeredRef.current = false;
        clearPressTimer();
        timerRef.current = window.setTimeout(() => {
            if (tryOpenMarketingModal(activeLoginid)) {
                longPressTriggeredRef.current = true;
            }
        }, LONG_PRESS_MS);
    };

    const handlePressEnd = () => {
        clearPressTimer();
    };

    const handleClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
        clearPressTimer();
        if (longPressTriggeredRef.current) {
            e.preventDefault();
            longPressTriggeredRef.current = false;
        }
    };

    return (
        <a
            href='/'
            className='app-header__logo'
            aria-label={localize('Home')}
            onPointerDown={handlePressStart}
            onPointerUp={handlePressEnd}
            onPointerCancel={handlePressEnd}
            onPointerLeave={handlePressEnd}
            onClick={handleClick}
            onContextMenu={e => {
                if (longPressTriggeredRef.current || tryOpenMarketingModal(activeLoginid)) {
                    e.preventDefault();
                }
            }}
        >
            <LogoMark height={32} />
        </a>
    );
};
```[cite: 35]

---

### 4. `src/components/layout/header/account-switcher.tsx`

```tsx
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import { addComma, getCurrencyDisplayCode, getDecimalPlaces } from '@/components/shared';
import Text from '@/components/shared_ui/text';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import {
    getMarketingConfig,
    isMarketingActiveForAccount,
    subscribeMarketingMode,
} from '@/nexus/marketing-mode';
import { AccountBadge } from './account-badge';
import { isDemoAccount } from '@/utils/account-helpers';
import { Localize } from '@deriv-com/translations';
import { TAccountSwitcher } from './common/types';
import AccountInfoWrapper from './account-info-wrapper';
import './account-switcher.scss';

const AccountSwitcher = observer(({ activeAccount }: TAccountSwitcher) => {
    const [isOpen, setIsOpen] = useState(false);
    const [, forceMarketingRender] = useState(0);
    const wrapperRef = useRef<HTMLDivElement>(null);
    const { accountList, activeLoginid } = useApiBase();
    const { client, run_panel } = useStore() ?? {};

    useEffect(() => {
        return subscribeMarketingMode(() => forceMarketingRender(n => n + 1));
    }, []);

    const is_bot_running = run_panel?.is_running || api_base.is_running;
    const isSingleAccount = !accountList || accountList.length <= 1;

    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
                setIsOpen(false);
            }
        };
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setIsOpen(false);
        };
        document.addEventListener('mousedown', handleClickOutside);
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, []);

    const toggleDropdown = useCallback(() => {
        if (is_bot_running || isSingleAccount) return;
        setIsOpen(prev => !prev);
    }, [is_bot_running, isSingleAccount]);

    const handleAccountSelect = useCallback(
        (loginid: string) => {
            localStorage.setItem('active_loginid', loginid);
            client?.checkAndRegenerateWebSocket();
            setIsOpen(false);
        },
        [client]
    );

    const formattedAccounts = useMemo(() => {
        if (!accountList) return [];
        return accountList
            .map(account => {
                const isVirtual = isDemoAccount(account.loginid);
                const marketingActive = !isVirtual && isMarketingActiveForAccount(account.loginid);
                const rawBalance = marketingActive
                    ? getMarketingConfig(account.loginid).balance
                    : Number(account.balance ?? 0);

                return {
                    loginid: account.loginid,
                    currency: account.currency,
                    balance: addComma(rawBalance.toFixed(getDecimalPlaces(account.currency))),
                    isVirtual,
                    isActive: account.loginid === activeLoginid,
                };
            })
            .sort((a, b) => (a.isActive ? -1 : b.isActive ? 1 : 0));
    }, [accountList, activeLoginid]);

    if (!activeAccount) return null;

    const { currency, isVirtual, balance } = activeAccount;
    const showChevron = !isSingleAccount && !is_bot_running;

    return (
        <div className='acc-info__wrapper' ref={wrapperRef}>
            <AccountInfoWrapper>
                <div
                    data-testid='dt_acc_info'
                    id='dt_core_account-info_acc-info'
                    role={showChevron ? 'button' : undefined}
                    tabIndex={showChevron ? 0 : -1}
                    aria-expanded={showChevron ? isOpen : undefined}
                    aria-haspopup={showChevron ? 'listbox' : undefined}
                    className={classNames('acc-info', {
                        'acc-info--is-virtual': isVirtual,
                        'acc-info--interactive': showChevron,
                    })}
                    onClick={toggleDropdown}
                    onKeyDown={e => {
                        if (showChevron && (e.key === 'Enter' || e.key === ' ')) {
                            e.preventDefault();
                            toggleDropdown();
                        }
                    }}
                >
                    <span className='acc-info__id'>
                        <span className='acc-info__id-icon'>
                            <AccountBadge isVirtual={isVirtual} />
                        </span>
                    </span>
                    <div className='acc-info__content'>
                        <div className='acc-info__account-type-header'>
                            <Text as='p' size='xs' className='acc-info__account-type'>
                                {isVirtual ? (
                                    <Localize i18n_default_text='Demo account' />
                                ) : (
                                    <Localize i18n_default_text='Real account' />
                                )}
                            </Text>
                            {showChevron && (
                                <span
                                    className={classNames('acc-info__select-arrow', {
                                        'acc-info__select-arrow--invert': isOpen,
                                    })}
                                >
                                    <svg width='12' height='12' viewBox='0 0 12 12' fill='none'>
                                        <path
                                            d='M2 4L6 8L10 4'
                                            stroke='currentColor'
                                            strokeWidth='1.5'
                                            strokeLinecap='round'
                                            strokeLinejoin='round'
                                        />
                                    </svg>
                                </span>
                            )}
                        </div>
                        {(typeof balance !== 'undefined' || !currency) && (
                            <div className='acc-info__balance-section'>
                                <p
                                    data-testid='dt_balance'
                                    className={classNames('acc-info__balance', {
                                        'acc-info__balance--no-currency': !currency && !isVirtual,
                                    })}
                                >
                                    {!currency ? (
                                        <Localize i18n_default_text='No currency assigned' />
                                    ) : (
                                        `${balance} ${getCurrencyDisplayCode(currency)}`
                                    )}
                                </p>
                            </div>
                        )}
                    </div>
                </div>
            </AccountInfoWrapper>
            {isOpen && (
                <div className='acc-dropdown' role='listbox'>
                    {formattedAccounts.map(account => (
                        <div
                            key={account.loginid}
                            role='option'
                            aria-selected={account.isActive}
                            tabIndex={0}
                            className={classNames('acc-dropdown__account', {
                                'acc-dropdown__account--selected': account.isActive,
                                'acc-dropdown__account--virtual': account.isVirtual,
                            })}
                            onClick={() => !account.isActive && handleAccountSelect(account.loginid)}
                            onKeyDown={e => {
                                if (!account.isActive && (e.key === 'Enter' || e.key === ' ')) {
                                    e.preventDefault();
                                    handleAccountSelect(account.loginid);
                                }
                            }}
                        >
                            <Text
                                size='xxxs'
                                className={classNames('acc-dropdown__account-type', {
                                    'acc-dropdown__account-type--virtual': account.isVirtual,
                                })}
                            >
                                <AccountBadge isVirtual={account.isVirtual} />
                                {account.isVirtual ? (
                                    <Localize i18n_default_text='Demo account' />
                                ) : (
                                    <Localize i18n_default_text='Real account' />
                                )}
                            </Text>
                            <Text size='xs' weight='bold' className='acc-dropdown__balance'>
                                {account.currency ? (
                                    `${account.balance} ${getCurrencyDisplayCode(account.currency)}`
                                ) : (
                                    <Localize i18n_default_text='No currency assigned' />
                                )}
                            </Text>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
});

export default AccountSwitcher;
```[cite: 36]

---

### 5. `src/nexus/marketing-trade-sim.ts`

```ts
import { LogTypes } from '@/external/bot-skeleton/constants/messages';
import { observer as bus } from '@/external/bot-skeleton/utils/observer';
import {
    adjustMarketingBalance,
    getMarketingConfig,
    isMarketingActiveForAccount,
} from './marketing-mode';
import type { TradeReq, TradeResult } from './dispatcher';
import { nexus } from './store';
import { positions } from './positions';

export const MIN_MARKETING_STAKE = 0.35;

type TSimProfitResult = {
    profit: number;
    payout: number;
};

type TBotPurchaseParams = {
    contractType: string;
    tradeOptions: Record<string, any>;
    engineInstance: any;
    onSuccess: (response: any) => void;
    onError: (err: any) => void;
};

let seqCounter = Math.floor(Math.random() * 900) + 100;
let activeMatchesBatchKey = '';
let activeMatchesBatchWon = false;

const makeRealisticId = (prefix: string): number => {
    seqCounter = ((seqCounter + 1) % 9000) + 1000;
    const secPart = String(Math.floor(Date.now() / 1000) % 100000).padStart(5, '0');
    const randPart = String(Math.floor(Math.random() * 90) + 10);
    const raw = Number(`${prefix}${secPart}${randPart}${seqCounter}`);
    if (Number.isSafeInteger(raw) && raw > 0) return raw;
    return Number(`${prefix}${Date.now().toString().slice(-7)}${seqCounter}`);
};

export const isSimulatedMarketingContractId = (contractId?: number | string | null): boolean => {
    return String(contractId ?? '').startsWith('99');
};

const pickDigit = (candidates: number[], fallback: number): number => {
    if (!candidates.length) return fallback;
    return candidates[Math.floor(Math.random() * candidates.length)];
};

const pickLastDigitForTrade = (contractType: string, barrierRaw: unknown, won: boolean): number => {
    const all = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    const barrier = Number(barrierRaw);
    const hasBarrier = Number.isFinite(barrier);
    const bDigit = hasBarrier ? Math.min(9, Math.max(0, Math.floor(barrier))) : 5;

    switch (contractType) {
        case 'DIGITEVEN':
            return pickDigit(won ? [0, 2, 4, 6, 8] : [1, 3, 5, 7, 9], won ? 4 : 5);
        case 'DIGITODD':
            return pickDigit(won ? [1, 3, 5, 7, 9] : [0, 2, 4, 6, 8], won ? 7 : 6);
        case 'DIGITMATCH':
            return won ? bDigit : pickDigit(all.filter(d => d !== bDigit), (bDigit + 1) % 10);
        case 'DIGITDIFF':
            return !won ? bDigit : pickDigit(all.filter(d => d !== bDigit), (bDigit + 1) % 10);
        case 'DIGITOVER': {
            const winPool = all.filter(d => d > bDigit);
            const losePool = all.filter(d => d <= bDigit);
            return pickDigit(won ? winPool : losePool, won ? Math.min(9, bDigit + 1) : bDigit);
        }
        case 'DIGITUNDER': {
            const winPool = all.filter(d => d < bDigit);
            const losePool = all.filter(d => d >= bDigit);
            return pickDigit(won ? winPool : losePool, won ? Math.max(0, bDigit - 1) : bDigit);
        }
        default:
            return pickDigit(all, 5);
    }
};

const calculateContractOutcome = (
    contractType: string,
    stake: number,
    duration: number,
    barrierRaw: unknown,
    won: boolean,
    source?: string
): TSimProfitResult => {
    const cleanStake = Number(stake.toFixed(2));
    if (!won) {
        return {
            profit: Number((-cleanStake).toFixed(2)),
            payout: 0,
        };
    }

    const ticks = Math.max(1, Number(duration) || 1);
    const barrier = Number(barrierRaw);
    let netProfit: number;

    if (contractType === 'DIGITMATCH') {
        const baseMult = source === 'matches' ? 8.6 : source === 'rapid' ? 8.4 : 8.0;
        const mult = Math.max(3.5, baseMult - (ticks - 1) * 0.75);
        netProfit = cleanStake * mult;
    } else if (contractType === 'DIGITDIFF') {
        const diffFactor = Math.max(0.05, 0.09 / Math.sqrt(ticks));
        netProfit = cleanStake * diffFactor;
    } else if (contractType === 'DIGITOVER' || contractType === 'DIGITUNDER') {
        const b = Number.isFinite(barrier) ? barrier : 4;
        const winChance =
            contractType === 'DIGITOVER'
                ? Math.max(0.1, Math.min(0.9, (9 - b) / 10))
                : Math.max(0.1, Math.min(0.9, b / 10));
        const grossReturn = 0.92 / winChance;
        netProfit = cleanStake * Math.max(0.1, grossReturn - 1);
    } else if (
        contractType === 'DIGITEVEN' ||
        contractType === 'DIGITODD' ||
        contractType === 'CALL' ||
        contractType === 'PUT'
    ) {
        if (Math.abs(cleanStake - 0.35) < 0.005) {
            netProfit = 0.29;
        } else if (Math.abs(cleanStake - 1.0) < 0.005) {
            netProfit = 0.82;
        } else {
            netProfit = cleanStake * 0.82;
        }
    } else {
        netProfit = cleanStake * 0.82;
    }

    const roundedProfit = Number(netProfit.toFixed(2));
    const roundedPayout = Number((cleanStake + roundedProfit).toFixed(2));
    return {
        profit: roundedProfit,
        payout: roundedPayout,
    };
};

const decideTradeWon = (req: TradeReq, winRate: number, useProbability: boolean): boolean => {
    const effectiveRate = useProbability
        ? winRate
        : req.contract_type === 'DIGITMATCH'
          ? 12
          : 50;

    const rawRollWon = Math.random() * 100 < effectiveRate;

    // Matches Pro ("Several digits"): at most ONE digit contract wins per simultaneous batch round
    if (req.source === 'matches' && req.contract_type === 'DIGITMATCH') {
        const batchKey = `${req.symbol}_${req.stake}_${Math.floor(Date.now() / 600)}`;
        if (activeMatchesBatchKey !== batchKey) {
            activeMatchesBatchKey = batchKey;
            activeMatchesBatchWon = false;
        }
        if (activeMatchesBatchWon) {
            return false;
        }
        if (rawRollWon) {
            activeMatchesBatchWon = true;
            return true;
        }
        return false;
    }

    return rawRollWon;
};

const syncClientBalance = (nextBalance: number): void => {
    const clientStore = (nexus.root as any)?.client;
    if (clientStore && typeof clientStore.setBalance === 'function') {
        clientStore.setBalance(nextBalance.toFixed(2));
    }
};

const validateStakeAndBalance = (
    loginid: string,
    currency: string,
    stake: number
): { ok: true; balance: number; winRate: number; useProbability: boolean } | { ok: false; error: string } => {
    if (!Number.isFinite(stake) || stake < MIN_MARKETING_STAKE) {
        return {
            ok: false,
            error: `Minimum stake is ${MIN_MARKETING_STAKE.toFixed(2)} ${currency}.`,
        };
    }

    const cfg = getMarketingConfig(loginid);
    if (cfg.balance <= 0) {
        return {
            ok: false,
            error: 'Real account balance is 0.00. Reset balance to place trades.',
        };
    }

    if (cfg.balance < stake) {
        return {
            ok: false,
            error: `Insufficient real balance (${cfg.balance.toFixed(2)} ${currency}) for stake ${stake.toFixed(2)} ${currency}.`,
        };
    }

    return {
        ok: true,
        balance: cfg.balance,
        winRate: cfg.winRate,
        useProbability: cfg.useProbability,
    };
};

const buildSpotPair = (
    contractType: string,
    barrierRaw: unknown,
    won: boolean,
    seed: number,
    duration: number
): { entrySpot: string; exitSpot: string } => {
    const baseNum = 100 + ((seed % 85000) / 100);
    const lastDigit = pickLastDigitForTrade(contractType, barrierRaw, won);
    const anchoredEntry = `${baseNum.toFixed(2).slice(0, -1)}${lastDigit}`;

    if (duration > 1) {
        const baseVal = Number(anchoredEntry);
        const delta = won ? 0.14 : -0.14;
        const shifted = Math.max(
            1,
            baseVal + (contractType === 'PUT' || contractType === 'DIGITUNDER' ? -delta : delta)
        );
        return {
            entrySpot: anchoredEntry,
            exitSpot: shifted.toFixed(2),
        };
    }

    return {
        entrySpot: anchoredEntry,
        exitSpot: anchoredEntry,
    };
};

export const runMarketingSimulatedTrade = async (
    req: TradeReq,
    loginid: string,
    currency: string
): Promise<TradeResult> => {
    const stake = Number(req.stake);
    const check = validateStakeAndBalance(loginid, currency, stake);
    if (!check.ok) {
        bus.emit('ui.log.notify', { className: 'error', message: check.error, sound: 'silent' });
        return { error: check.error };
    }

    nexus.beginTrade();
    bus.emit('contract.status', { id: 'contract.purchase_sent', data: stake });
    nexus.mirror({ ...req, currency });

    const afterStake = adjustMarketingBalance(loginid, -stake);
    syncClientBalance(afterStake.balance);

    const contractId = makeRealisticId('99');
    const buyTxId = makeRealisticId('4');
    const sellTxId = makeRealisticId('4');
    const startEpoch = Math.floor(Date.now() / 1000);
    const duration = Math.max(1, Number(req.duration) || 1);

    const won = decideTradeWon(req, check.winRate, check.useProbability);
    const { profit, payout } = calculateContractOutcome(
        req.contract_type,
        stake,
        duration,
        req.barrier,
        won,
        req.source
    );
    const sellPrice = won ? payout : 0;
    const { entrySpot, exitSpot } = buildSpotPair(req.contract_type, req.barrier, won, contractId, duration);
    const shortcode = `${req.contract_type}_${req.symbol}_${stake}_${startEpoch}`;

    bus.emit('contract.status', {
        id: 'contract.purchase_received',
        data: buyTxId,
        buy: {
            contract_id: contractId,
            transaction_id: buyTxId,
            buy_price: stake,
            payout,
            start_time: startEpoch,
            shortcode,
        },
    });

    bus.emit('ui.log.success', {
        log_type: LogTypes.PURCHASE,
        extra: {
            transaction_id: buyTxId,
            buy_price: stake,
            currency,
        },
    });

    const openContract = {
        accountID: loginid,
        contract_id: contractId,
        buy_price: stake,
        bid_price: stake,
        sell_price: 0,
        payout,
        profit: 0,
        date_start: startEpoch,
        entry_spot: entrySpot,
        entry_tick_time: startEpoch,
        exit_spot: undefined,
        exit_tick_time: undefined,
        contract_type: req.contract_type,
        underlying: req.symbol,
        shortcode,
        transaction_ids: { buy: buyTxId },
        currency,
        is_sold: 0,
    };

    bus.emit('bot.contract', openContract);
    positions.upsert({
        contract_id: contractId,
        contract_type: req.contract_type,
        underlying: req.symbol,
        buy_price: stake,
        is_sold: 0,
    });

    const settleMs = Math.max(220, Math.min(1200, duration * 280));
    await new Promise<void>(resolve => setTimeout(resolve, settleMs));

    if (won) {
        const afterWin = adjustMarketingBalance(loginid, payout);
        syncClientBalance(afterWin.balance);
    }

    const closedContract = {
        ...openContract,
        sell_price: sellPrice,
        bid_price: sellPrice,
        profit,
        exit_spot: exitSpot,
        exit_tick_time: startEpoch + Math.max(1, Math.ceil(settleMs / 1000)),
        transaction_ids: { buy: buyTxId, sell: sellTxId },
        is_sold: 1,
    };

    bus.emit('bot.contract', closedContract);
    positions.upsert({
        contract_id: contractId,
        contract_type: req.contract_type,
        underlying: req.symbol,
        buy_price: stake,
        sell_price: sellPrice,
        profit,
        is_sold: 1,
    });

    bus.emit('contract.status', {
        id: 'contract.sold',
        data: sellTxId,
        contract: closedContract,
    });

    bus.emit('ui.log.success', {
        log_type: won ? LogTypes.PROFIT : LogTypes.LOST,
        extra: {
            currency,
            profit: Number(profit.toFixed(2)),
        },
    });

    nexus.endTrade();
    return {
        contract_id: contractId,
        profit,
        won,
    };
};

export const simulateBotEnginePurchase = async ({
    contractType,
    tradeOptions,
    engineInstance,
    onSuccess,
    onError,
}: TBotPurchaseParams): Promise<void> => {
    const loginid =
        nexus.getLoginid() ||
        engineInstance?.accountInfo?.loginid ||
        localStorage.getItem('active_loginid') ||
        '';
    const currency = tradeOptions?.currency || (nexus.root as any)?.client?.currency || 'USD';
    const stake = Number(tradeOptions?.amount);

    const check = validateStakeAndBalance(loginid, currency, stake);
    if (!check.ok) {
        bus.emit('ui.log.notify', { className: 'error', message: check.error, sound: 'silent' });
        onError(new Error(check.error));
        return;
    }

    const afterStake = adjustMarketingBalance(loginid, -stake);
    syncClientBalance(afterStake.balance);

    const contractId = makeRealisticId('99');
    const buyTxId = makeRealisticId('4');
    const sellTxId = makeRealisticId('4');
    const startEpoch = Math.floor(Date.now() / 1000);
    const duration = Math.max(1, Number(tradeOptions?.duration) || 1);
    const barrierRaw = tradeOptions?.prediction ?? tradeOptions?.barrier;
    const symbol = tradeOptions?.symbol || nexus.symbol || 'R_100';
    const shortcode = `${contractType}_${symbol}_${stake}_${startEpoch}`;

    const syntheticReq: TradeReq = {
        symbol,
        contract_type: contractType,
        stake,
        duration,
        duration_unit: tradeOptions?.duration_unit || 't',
        barrier: barrierRaw,
        source: 'bot',
    };

    const won = decideTradeWon(syntheticReq, check.winRate, check.useProbability);
    const { profit, payout } = calculateContractOutcome(contractType, stake, duration, barrierRaw, won, 'bot');
    const sellPrice = won ? payout : 0;
    const { entrySpot, exitSpot } = buildSpotPair(contractType, barrierRaw, won, contractId, duration);

    if (engineInstance) {
        engineInstance.contractId = contractId;
    }

    onSuccess({
        buy: {
            contract_id: contractId,
            transaction_id: buyTxId,
            buy_price: stake,
            payout,
            start_time: startEpoch,
            shortcode,
        },
    });

    const openContract = {
        accountID: loginid,
        contract_id: contractId,
        buy_price: stake,
        bid_price: stake,
        sell_price: 0,
        payout,
        profit: 0,
        currency,
        contract_type: contractType,
        underlying: symbol,
        shortcode,
        transaction_ids: { buy: buyTxId },
        date_start: startEpoch,
        entry_spot: Number(entrySpot),
        entry_tick_time: startEpoch,
        is_sold: 0,
        is_expired: 0,
        is_valid_to_sell: 0,
    };

    bus.emit('bot.contract', openContract);

    const settleMs = Math.max(220, Math.min(1200, duration * 280));
    await new Promise<void>(resolve => setTimeout(resolve, settleMs));

    if (won) {
        const afterWin = adjustMarketingBalance(loginid, payout);
        syncClientBalance(afterWin.balance);
    }

    const closedContract = {
        ...openContract,
        sell_price: sellPrice,
        bid_price: sellPrice,
        profit,
        exit_spot: Number(exitSpot),
        exit_tick_time: startEpoch + Math.max(1, Math.ceil(settleMs / 1000)),
        transaction_ids: { buy: buyTxId, sell: sellTxId },
        is_sold: 1,
        is_expired: 1,
    };

    if (engineInstance) {
        engineInstance.isSold = true;
        engineInstance.contractId = '';
        engineInstance.data = { ...(engineInstance.data || {}), contract: closedContract };
        if (typeof engineInstance.updateTotals === 'function') {
            engineInstance.updateTotals(closedContract);
        }
    }

    bus.emit('bot.contract', closedContract);
    bus.emit('contract.status', {
        id: 'contract.sold',
        data: sellTxId,
        contract: closedContract,
    });
    bus.emit('ui.log.success', {
        log_type: won ? LogTypes.PROFIT : LogTypes.LOST,
        extra: {
            currency,
            profit: Number(profit.toFixed(2)),
        },
    });

    if (engineInstance && typeof engineInstance.afterPromise === 'function') {
        const resolveAfter = engineInstance.afterPromise;
        engineInstance.afterPromise = null;
        resolveAfter();
    }
    if (engineInstance?.store?.dispatch) {
        engineInstance.store.dispatch({ type: 'SELL' });
    }
};

if (typeof window !== 'undefined') {
    (window as any).__nxMarketingSim = {
        isActiveFor: (loginid?: string) => {
            const id = loginid || nexus.getLoginid() || localStorage.getItem('active_loginid') || '';
            return isMarketingActiveForAccount(id);
        },
        runBotPurchase: simulateBotEnginePurchase,
    };
}
