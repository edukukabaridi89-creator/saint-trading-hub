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
    const [enabledInput, setEnabledInput] = useState<boolean>(config.enabled);

    useEffect(() => {
        if (isOpen && activeLoginid) {
            const latest = getMarketingConfig(activeLoginid);
            setBalanceInput(String(latest.balance));
            setWinRateInput(latest.winRate);
            setEnabledInput(latest.enabled ? true : true);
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
        });

        if (client && saved.enabled) {
            client.setBalance(saved.balance.toFixed(2));
        }

        setMarketingModalOpen(false);
    };

    const handleDisable = () => {
        saveMarketingConfig(activeLoginid, { enabled: false });
        setEnabledInput(false);
        // Trigger WebSocket refresh so real account balance syncs cleanly if desired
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

                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                            <span>Profitability / Win Rate</span>
                            <strong>{winRateInput}%</strong>
                        </div>
                        <input
                            type='range'
                            min={0}
                            max={100}
                            step={1}
                            value={winRateInput}
                            onChange={e => setWinRateInput(Number(e.target.value))}
                            style={{ width: '100%', cursor: 'pointer' }}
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
