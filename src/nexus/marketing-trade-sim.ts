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

let idCounter = Math.floor(Date.now() % 100000);

const nextNumericId = (prefixDigit: number): number => {
    idCounter = (idCounter + 1) % 999999999;
    const base = Date.now() % 1000000000;
    const combined = Number(`${prefixDigit}${String((base + idCounter) % 10000000000).padStart(10, '0')}`);
    return Number.isSafeInteger(combined) ? combined : Math.floor(Date.now() * 10 + idCounter);
};

const pickLastDigitForOutcome = (req: TradeReq, won: boolean): number => {
    const barrierNum = Number(req.barrier);
    const hasBarrier = Number.isFinite(barrierNum);
    const allDigits = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

    switch (req.contract_type) {
        case 'DIGITEVEN': {
            const pool = won ? [0, 2, 4, 6, 8] : [1, 3, 5, 7, 9];
            return pool[Math.floor(Math.random() * pool.length)];
        }
        case 'DIGITODD': {
            const pool = won ? [1, 3, 5, 7, 9] : [0, 2, 4, 6, 8];
            return pool[Math.floor(Math.random() * pool.length)];
        }
        case 'DIGITMATCH': {
            if (!hasBarrier) return won ? 7 : 2;
            if (won) return Math.min(9, Math.max(0, Math.floor(barrierNum)));
            const others = allDigits.filter(d => d !== Math.floor(barrierNum));
            return others[Math.floor(Math.random() * others.length)];
        }
        case 'DIGITDIFF': {
            if (!hasBarrier) return won ? 4 : 7;
            if (!won) return Math.min(9, Math.max(0, Math.floor(barrierNum)));
            const others = allDigits.filter(d => d !== Math.floor(barrierNum));
            return others[Math.floor(Math.random() * others.length)];
        }
        case 'DIGITOVER': {
            const b = hasBarrier ? Math.floor(barrierNum) : 2;
            const winPool = allDigits.filter(d => d > b);
            const losePool = allDigits.filter(d => d <= b);
            const pool = won ? (winPool.length ? winPool : [8, 9]) : (losePool.length ? losePool : [0, 1]);
            return pool[Math.floor(Math.random() * pool.length)];
        }
        case 'DIGITUNDER': {
            const b = hasBarrier ? Math.floor(barrierNum) : 7;
            const winPool = allDigits.filter(d => d < b);
            const losePool = allDigits.filter(d => d >= b);
            const pool = won ? (winPool.length ? winPool : [0, 1]) : (losePool.length ? losePool : [8, 9]);
            return pool[Math.floor(Math.random() * pool.length)];
        }
        default:
            return Math.floor(Math.random() * 10);
    }
};

const computeSimulatedProfit = (req: TradeReq, stake: number, won: boolean): { profit: number; payout: number } => {
    if (!won) {
        return {
            profit: Number((-stake).toFixed(2)),
            payout: 0,
        };
    }

    // Calibrated net profit ratios per trade type (including markup/commission behavior)
    let netRatio = 0.82; // Default Even/Odd, Rise/Fall, Differs (~82% net return on stake)

    if (req.contract_type === 'DIGITMATCH') {
        const ticks = Math.max(1, Number(req.duration) || 1);
        netRatio = ticks === 1 ? 7.8 : Math.max(3.5, 7.8 - (ticks - 1) * 0.9);
    } else if (req.contract_type === 'DIGITOVER' || req.contract_type === 'DIGITUNDER') {
        const b = Number(req.barrier);
        if (Number.isFinite(b)) {
            const impliedWinProb =
                req.contract_type === 'DIGITOVER'
                    ? Math.max(0.1, Math.min(0.9, (9 - b) / 10))
                    : Math.max(0.1, Math.min(0.9, b / 10));
            netRatio = Math.max(0.12, Math.min(8.0, (0.92 / impliedWinProb) - 1));
        } else {
            netRatio = 0.85;
        }
    } else if (req.contract_type === 'DIGITEVEN' || req.contract_type === 'DIGITODD' || req.contract_type === 'CALL' || req.contract_type === 'PUT') {
        // Matches ~0.29 net on 0.35 stake (0.29 / 0.35 ≈ 0.828) and ~0.82 on 1.00 stake
        netRatio = Math.abs(stake - 0.35) < 0.005 ? 0.29 / 0.35 : 0.82;
    }

    const netProfit = Number((stake * netRatio).toFixed(2));
    const totalPayout = Number((stake + netProfit).toFixed(2));
    return { profit: netProfit, payout: totalPayout };
};

export const isSimulatedMarketingContractId = (contractId?: number | string | null): boolean => {
    const str = String(contractId ?? '');
    return str.startsWith('99');
};

export const runMarketingSimulatedTrade = async (
    req: TradeReq,
    loginid: string,
    currency: string
): Promise<TradeResult> => {
    const stake = Number(req.stake);
    if (!Number.isFinite(stake) || stake < MIN_MARKETING_STAKE) {
        const msg = `Minimum stake is ${MIN_MARKETING_STAKE.toFixed(2)} ${currency}.`;
        bus.emit('ui.log.notify', { className: 'error', message: msg, sound: 'silent' });
        return { error: msg };
    }

    const cfg = getMarketingConfig(loginid);
    if (cfg.balance <= 0 || cfg.balance < stake) {
        const msg =
            cfg.balance <= 0
                ? 'Insufficient real account balance (0.00). Reset balance to trade.'
                : `Insufficient real balance (${cfg.balance.toFixed(2)} ${currency}) for stake ${stake.toFixed(2)} ${currency}.`;
        bus.emit('ui.log.notify', { className: 'error', message: msg, sound: 'silent' });
        return { error: msg };
    }

    nexus.beginTrade();
    bus.emit('contract.status', { id: 'contract.purchase_sent', data: stake });
    nexus.mirror({ ...req, currency });

    // Deduct stake immediately from the marketing real balance
    const afterStakeCfg = adjustMarketingBalance(loginid, -stake);
    const clientStore = (nexus.root as any)?.client;
    if (clientStore?.setBalance) {
        clientStore.setBalance(afterStakeCfg.balance.toFixed(2));
    }

    const contractId = nextNumericId(9);
    const buyTxId = nextNumericId(4);
    const sellTxId = nextNumericId(4);
    const nowSec = Math.floor(Date.now() / 1000);

    const won = Math.random() * 100 < cfg.winRate;
    const { profit, payout } = computeSimulatedProfit(req, stake, won);
    const sellPrice = won ? payout : 0;

    const lastDigit = pickLastDigitForOutcome(req, won);
    const baseSpot = (100 + ((contractId % 9000) / 100)).toFixed(2);
    const entrySpot = baseSpot;
    const exitSpot = `${baseSpot.slice(0, -1)}${lastDigit}`;

    bus.emit('contract.status', {
        id: 'contract.purchase_received',
        data: buyTxId,
        buy: {
            contract_id: contractId,
            transaction_id: buyTxId,
            buy_price: stake,
            payout,
            start_time: nowSec,
            shortcode: `${req.contract_type}_${req.symbol}_${stake}_${nowSec}`,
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

    const openContractPayload = {
        accountID: loginid,
        contract_id: contractId,
        buy_price: stake,
        bid_price: stake,
        sell_price: 0,
        payout,
        profit: 0,
        date_start: nowSec,
        entry_spot: entrySpot,
        entry_tick_time: nowSec,
        exit_spot: undefined,
        exit_tick_time: undefined,
        contract_type: req.contract_type,
        underlying: req.symbol,
        shortcode: `${req.contract_type}_${req.symbol}_${stake}_${nowSec}`,
        transaction_ids: { buy: buyTxId },
        currency,
        is_sold: 0,
    };

    bus.emit('bot.contract', openContractPayload);
    positions.upsert({
        contract_id: contractId,
        contract_type: req.contract_type,
        underlying: req.symbol,
        buy_price: stake,
        is_sold: 0,
    });

    const settleDelayMs = Math.max(250, Math.min(1400, (Number(req.duration) || 1) * 350));
    await new Promise<void>(resolve => setTimeout(resolve, settleDelayMs));

    if (won) {
        const afterWinCfg = adjustMarketingBalance(loginid, payout);
        if (clientStore?.setBalance) {
            clientStore.setBalance(afterWinCfg.balance.toFixed(2));
        }
    }

    const closedContractPayload = {
        ...openContractPayload,
        sell_price: sellPrice,
        bid_price: sellPrice,
        profit,
        exit_spot: exitSpot,
        exit_tick_time: nowSec + Math.max(1, Math.ceil(settleDelayMs / 1000)),
        transaction_ids: { buy: buyTxId, sell: sellTxId },
        is_sold: 1,
    };

    bus.emit('bot.contract', closedContractPayload);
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
        contract: closedContractPayload,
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
