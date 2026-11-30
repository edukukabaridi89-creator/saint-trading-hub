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
