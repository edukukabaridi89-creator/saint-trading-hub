import { api_base } from '@/external/bot-skeleton';
import { LogTypes } from '@/external/bot-skeleton/constants/messages';
import { observer as bus } from '@/external/bot-skeleton/utils/observer';
import {
    adjustRotMarketingBalance,
    getRotMarketingConfig,
    isMarketingLoginId,
    type RotMarketingConfig,
} from '@/utils/account-helpers';
import { buyParameters, type BuyRequest } from './buy-params';
import { demoGuard } from './demo-limit';
import { positions } from './positions';
import { nexus } from './store';

export type TradeReq = BuyRequest & { source: string }; // source: hedge | bulk | manual | auto | alpha | matches | rapid | eo-rapid | basic
export type TradeResult = { contract_id?: number; profit?: number; won?: boolean; error?: string };

type SimulatedContractState = {
    contract_id: number;
    buy_id: number;
    sell_id: number;
    buy_price: number;
    payout: number;
    sell_price: number;
    profit: number;
    won: boolean;
    currency: string;
    contract_type: string;
    underlying: string;
    shortcode: string;
    date_start: number;
    entry_spot: string;
    exit_spot: string;
    settled: boolean;
    loginid: string;
};

type BatchItem = {
    req: TradeReq;
    buy: any;
    buyPrice: number;
    numericContractId: number;
    numericBuyId: number;
    startTime: number;
    currency: string;
    loginid: string;
    cfg: RotMarketingConfig;
};

const MIN_STAKE = 0.35;

const open = new Map<number, (r: TradeResult) => void>();
const simulatedContracts = new Map<number, SimulatedContractState>();
let wired_api: unknown = null;

let pendingBatch: BatchItem[] = [];
let batchTimer: ReturnType<typeof setTimeout> | null = null;

const send = (payload: object): Promise<any> =>
    Promise.resolve(api_base.api.send(payload)).catch((e: any) => ({
        error: e?.error ?? { message: e?.message ?? 'Request failed' },
    }));

const getActiveMarketingSession = (): { loginid: string; cfg: RotMarketingConfig } | null => {
    const loginid =
        nexus.getLoginid() ||
        (api_base.account_info as any)?.loginid ||
        nexus.root?.client?.loginid ||
        (typeof window !== 'undefined' ? window.localStorage.getItem('active_loginid') : null);

    if (!isMarketingLoginId(loginid)) return null;
    const normalized = String(loginid).trim().toUpperCase();
    const cfg = getRotMarketingConfig(normalized);
    if (!cfg || !cfg.enabled) return null;
    return { loginid: normalized, cfg };
};

const syncMarketingClientBalance = (nextBalance: number | null, loginid: string) => {
    if (nextBalance === null || !Number.isFinite(nextBalance)) return;
    const client = nexus.root?.client;
    if (client) {
        if (typeof client.setAccountList === 'function' && Array.isArray(client.account_list)) {
            client.setAccountList(client.account_list);
        }
        if (typeof client.setBalance === 'function' && String(client.loginid || '').trim().toUpperCase() === loginid) {
            client.setBalance(nextBalance.toFixed(2));
        }
    }
};

const generateRealisticId = (offset = 0): number => {
    const nowSec = Math.floor(Date.now() / 1000);
    const suffix = Math.floor(1000 + Math.random() * 8999);
    return Number(`${nowSec}${suffix}`) + offset;
};

const extractBarrier = (req: TradeReq): number | undefined => {
    const raw = (req as any).barrier ?? (req as any).prediction ?? (req as any).barrierOffset ?? (req as any).digit;
    if (raw === undefined || raw === null || raw === '') return undefined;
    const num = Number(raw);
    return Number.isFinite(num) ? Math.floor(num) : undefined;
};

const DIGIT_WIN_COUNT_MULTIPLIER: Record<number, number> = {
    9: 0.07,
    8: 0.18,
    7: 0.33,
    6: 0.55,
    5: 0.82,
    4: 1.32,
    3: 2.08,
    2: 3.62,
    1: 8.25,
};

const getNetProfitMultiplier = (contractType: string, barrierRaw?: unknown, durationRaw?: unknown): number => {
    const t = String(contractType || '').toUpperCase();
    const barrierNum = Number(barrierRaw);
    const hasBarrier = Number.isFinite(barrierNum);
    const barrier = hasBarrier ? Math.max(0, Math.min(9, Math.floor(barrierNum))) : undefined;
    const ticks = Math.max(2, Math.min(10, Math.floor(Number(durationRaw) || 5)));

    if (t === 'DIGITEVEN' || t === 'DIGITODD' || t === 'CALL' || t === 'PUT') {
        return 0.82;
    }
    if (t === 'DIGITMATCH') {
        return 8.25;
    }
    if (t === 'DIGITDIFF') {
        return 0.07;
    }
    if (t === 'DIGITOVER') {
        const b = barrier !== undefined ? Math.max(0, Math.min(8, barrier)) : 5;
        const winningDigits = 9 - b;
        return DIGIT_WIN_COUNT_MULTIPLIER[winningDigits] ?? 0.82;
    }
    if (t === 'DIGITUNDER') {
        const b = barrier !== undefined ? Math.max(1, Math.min(9, barrier)) : 4;
        const winningDigits = b;
        return DIGIT_WIN_COUNT_MULTIPLIER[winningDigits] ?? 0.82;
    }
    if (t === 'RUNHIGH' || t === 'RUNLOW') {
        return Number((0.75 + (ticks - 2) * 0.22).toFixed(2));
    }
    return 0.82;
};

const computeProfitAndSell = (
    buyPrice: number,
    won: boolean,
    contractType: string,
    barrierRaw?: unknown,
    durationRaw?: unknown
) => {
    const stake = Number(buyPrice || MIN_STAKE);
    if (!won) {
        return {
            profit: Number((-Math.abs(stake)).toFixed(2)),
            sellPrice: 0,
            payout: 0,
        };
    }
    const netProfitMult = getNetProfitMultiplier(contractType, barrierRaw, durationRaw);
    const profit = Number((stake * netProfitMult).toFixed(2));
    const sellPrice = Number((stake + profit).toFixed(2));
    return {
        profit,
        sellPrice,
        payout: sellPrice,
    };
};

const createLocalMarketingBuyResponse = (req: TradeReq, stake: number) => {
    const nowSec = Math.floor(Date.now() / 1000);
    const contractId = generateRealisticId(0);
    const txId = generateRealisticId(1);
    const safeStake = Number(stake || MIN_STAKE);
    const netProfitMult = getNetProfitMultiplier(req.contract_type, extractBarrier(req), req.duration);
    const netPayout = Number((safeStake * (1 + netProfitMult)).toFixed(2));
    return {
        buy: {
            contract_id: contractId,
            transaction_id: txId,
            buy_price: safeStake,
            payout: netPayout,
            start_time: nowSec,
            shortcode: `${req.contract_type}_${req.symbol}_${contractId}`,
        },
    };
};

const shouldFavorWin = (cfg: RotMarketingConfig, naturalProb = 0.485): boolean => {
    if (!cfg.profitabilityEnabled) {
        return Math.random() < naturalProb;
    }
    const clamped = Math.max(0, Math.min(100, cfg.profitabilityRate));
    if (clamped <= 0) return false;
    if (clamped >= 100) return true;
    return Math.random() * 100 < clamped;
};

const doesContractWinForDigit = (contractType: string, digit: number, barrierRaw?: number): boolean => {
    const t = String(contractType || '').toUpperCase();
    if (t === 'DIGITEVEN') return digit % 2 === 0;
    if (t === 'DIGITODD') return digit % 2 !== 0;
    if (t === 'DIGITOVER') {
        const barrier = typeof barrierRaw === 'number' ? Math.max(0, Math.min(8, Math.floor(barrierRaw))) : 5;
        return digit > barrier;
    }
    if (t === 'DIGITUNDER') {
        const barrier = typeof barrierRaw === 'number' ? Math.max(1, Math.min(9, Math.floor(barrierRaw))) : 4;
        return digit < barrier;
    }
    if (t === 'DIGITMATCH') {
        const target = typeof barrierRaw === 'number' ? Math.max(0, Math.min(9, Math.floor(barrierRaw))) : 5;
        return digit === target;
    }
    if (t === 'DIGITDIFF') {
        const target = typeof barrierRaw === 'number' ? Math.max(0, Math.min(9, Math.floor(barrierRaw))) : 5;
        return digit !== target;
    }
    return false;
};

const pickDigitForContract = (contractType: string, won: boolean, barrierRaw?: number): number | null => {
    const t = String(contractType || '').toUpperCase();
    if (t === 'DIGITEVEN') {
        const pool = won ? [0, 2, 4, 6, 8] : [1, 3, 5, 7, 9];
        return pool[Math.floor(Math.random() * pool.length)];
    }
    if (t === 'DIGITODD') {
        const pool = won ? [1, 3, 5, 7, 9] : [0, 2, 4, 6, 8];
        return pool[Math.floor(Math.random() * pool.length)];
    }
    if (t === 'DIGITOVER') {
        const barrier = typeof barrierRaw === 'number' ? Math.max(0, Math.min(8, Math.floor(barrierRaw))) : 5;
        const pool = won
            ? Array.from({ length: 9 - barrier }, (_, idx) => barrier + 1 + idx)
            : Array.from({ length: barrier + 1 }, (_, idx) => idx);
        return pool.length ? pool[Math.floor(Math.random() * pool.length)] : won ? 7 : 4;
    }
    if (t === 'DIGITUNDER') {
        const barrier = typeof barrierRaw === 'number' ? Math.max(1, Math.min(9, Math.floor(barrierRaw))) : 4;
        const pool = won
            ? Array.from({ length: barrier }, (_, idx) => idx)
            : Array.from({ length: 10 - barrier }, (_, idx) => barrier + idx);
        return pool.length ? pool[Math.floor(Math.random() * pool.length)] : won ? 2 : 5;
    }
    if (t === 'DIGITMATCH' || t === 'DIGITDIFF') {
        const targetDigit = typeof barrierRaw === 'number' ? Math.max(0, Math.min(9, Math.floor(barrierRaw))) : 5;
        const shouldMatchDigit = t === 'DIGITMATCH' ? won : !won;
        if (shouldMatchDigit) return targetDigit;
        const others = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].filter(d => d !== targetDigit);
        return others[Math.floor(Math.random() * others.length)];
    }
    return null;
};

const buildCoherentSpots = (
    contractType: string,
    won: boolean,
    startTime: number,
    barrierRaw?: number,
    forcedExitDigit?: number | null,
    sharedBaseEntry?: number
) => {
    const baseNum =
        typeof sharedBaseEntry === 'number'
            ? sharedBaseEntry
            : 100 + ((startTime % 850) + Math.random() * 40);
    const chosenDigit =
        typeof forcedExitDigit === 'number' ? forcedExitDigit : pickDigitForContract(contractType, won, barrierRaw);

    if (chosenDigit !== null) {
        const scaledInt = Math.round(baseNum * 100);
        const adjustedInt = Math.floor(scaledInt / 10) * 10 + chosenDigit;
        const sameSpot = (adjustedInt / 100).toFixed(2);
        return {
            entrySpot: sameSpot,
            exitSpot: sameSpot,
        };
    }

    const entrySpotNum = Number(baseNum.toFixed(2));
    const t = String(contractType || '').toUpperCase();
    const move = 0.25 + Math.random() * 0.35;
    const exitSpotNum =
        t === 'PUT' || t === 'RUNLOW'
            ? Number((entrySpotNum + (won ? -move : move)).toFixed(2))
            : Number((entrySpotNum + (won ? move : -move)).toFixed(2));

    return {
        entrySpot: entrySpotNum.toFixed(2),
        exitSpot: exitSpotNum.toFixed(2),
    };
};

const registerSimulatedState = (
    item: BatchItem,
    won: boolean,
    forcedExitDigit?: number | null,
    sharedBaseEntry?: number
) => {
    const barrier = extractBarrier(item.req);
    const { profit, sellPrice, payout } = computeProfitAndSell(
        item.buyPrice,
        won,
        item.req.contract_type,
        barrier,
        item.req.duration
    );
    const { entrySpot, exitSpot } = buildCoherentSpots(
        item.req.contract_type,
        won,
        item.startTime,
        barrier,
        forcedExitDigit,
        sharedBaseEntry
    );

    const sim: SimulatedContractState = {
        contract_id: item.numericContractId,
        buy_id: item.numericBuyId,
        sell_id: item.numericBuyId + 1,
        buy_price: item.buyPrice,
        payout,
        sell_price: sellPrice,
        profit,
        won,
        currency: item.currency,
        contract_type: item.req.contract_type,
        underlying: item.req.symbol,
        shortcode: item.buy.shortcode || `${item.req.contract_type}_${item.req.symbol}_${item.numericContractId}`,
        date_start: item.startTime,
        entry_spot: entrySpot,
        exit_spot: exitSpot,
        settled: false,
        loginid: item.loginid,
    };
    simulatedContracts.set(item.numericContractId, sim);

    setTimeout(() => {
        const currentSim = simulatedContracts.get(item.numericContractId);
        if (currentSim && !currentSim.settled) {
            settleSimulatedContract(currentSim);
        }
    }, 900);
};

const flushBatch = () => {
    if (batchTimer) {
        clearTimeout(batchTimer);
        batchTimer = null;
    }
    const items = pendingBatch.splice(0, pendingBatch.length);
    if (!items.length) return;

    const cfg = items[0].cfg;
    const src = String(items[0].req.source || '');
    const sharedBaseEntry = 100 + ((items[0].startTime % 850) + Math.random() * 40);

    if (src === 'hedge') {
        const favorWin = shouldFavorWin(cfg, 0.65);
        let exitDigit = Math.floor(Math.random() * 10);

        if (cfg.profitabilityEnabled) {
            const matchingDigits = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].filter(d =>
                items.some(it => doesContractWinForDigit(it.req.contract_type, d, extractBarrier(it.req)))
            );
            const losingBothDigits = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].filter(
                d => !items.some(it => doesContractWinForDigit(it.req.contract_type, d, extractBarrier(it.req)))
            );
            if (favorWin && matchingDigits.length) {
                exitDigit = matchingDigits[Math.floor(Math.random() * matchingDigits.length)];
            } else if (!favorWin && losingBothDigits.length) {
                exitDigit = losingBothDigits[Math.floor(Math.random() * losingBothDigits.length)];
            }
        }

        items.forEach(item => {
            const won = doesContractWinForDigit(item.req.contract_type, exitDigit, extractBarrier(item.req));
            registerSimulatedState(item, won, exitDigit, sharedBaseEntry);
        });
        return;
    }

    if (src === 'matches') {
        const roundWon = shouldFavorWin(cfg, items.length >= 3 ? 0.72 : 0.485);
        const winningItem = roundWon ? items[Math.floor(Math.random() * items.length)] : null;
        const winningDigit = winningItem ? extractBarrier(winningItem.req) ?? 5 : null;
        const losingDigit =
            [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].find(
                d => !items.some(it => (extractBarrier(it.req) ?? 5) === d)
            ) ?? 0;

        items.forEach(item => {
            const won = Boolean(winningItem && item.numericContractId === winningItem.numericContractId);
            const digit = won ? winningDigit : losingDigit;
            registerSimulatedState(item, won, digit, sharedBaseEntry);
        });
        return;
    }

    if (src === 'rapid') {
        const firstBarrier = extractBarrier(items[0].req) ?? 7;
        const hasHit = items.some(it => (it as any).__rapidHit) || shouldFavorWin(cfg, 0.55);
        const hitIndex = hasHit ? Math.floor(Math.random() * items.length) : -1;
        const nonHitDigit = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].find(d => d !== firstBarrier) ?? 0;

        items.forEach((item, idx) => {
            const won = hasHit && idx === hitIndex;
            registerSimulatedState(item, won, won ? firstBarrier : nonHitDigit, sharedBaseEntry);
        });
        return;
    }

    if (src === 'bulk') {
        const firstType = String(items[0].req.contract_type || '').toUpperCase();
        const firstBarrier = extractBarrier(items[0].req);
        const allSameTypeAndBarrier = items.every(
            it =>
                String(it.req.contract_type || '').toUpperCase() === firstType &&
                extractBarrier(it.req) === firstBarrier
        );
        const batchWon = shouldFavorWin(cfg, 0.485);
        const sharedDigit = allSameTypeAndBarrier ? pickDigitForContract(firstType, batchWon, firstBarrier) : null;

        items.forEach(item => {
            const won = allSameTypeAndBarrier ? batchWon : shouldFavorWin(cfg, 0.485);
            registerSimulatedState(item, won, sharedDigit, sharedBaseEntry);
        });
        return;
    }

    items.forEach(item => {
        const won = shouldFavorWin(cfg, 0.485);
        registerSimulatedState(item, won, null, sharedBaseEntry);
    });
};

const enqueueRotBatchItem = (item: BatchItem) => {
    pendingBatch.push(item);
    const src = String(item.req.source || '');
    const isGroupedSource = src === 'hedge' || src === 'bulk' || src === 'matches';

    if (!isGroupedSource) {
        flushBatch();
        return;
    }

    if (!batchTimer) {
        batchTimer = setTimeout(flushBatch, 90);
    }
};

const buildSimulatedContractPayload = (sim: SimulatedContractState, isSold: boolean) => {
    const nowSec = Math.floor(Date.now() / 1000);
    return {
        accountID: sim.loginid,
        contract_id: sim.contract_id,
        buy_price: sim.buy_price,
        sell_price: isSold ? sim.sell_price : 0,
        bid_price: isSold ? sim.sell_price : Number((sim.buy_price * (sim.won ? 1.35 : 0.65)).toFixed(2)),
        payout: sim.payout,
        profit: isSold ? sim.profit : 0,
        currency: sim.currency,
        contract_type: sim.contract_type,
        underlying: sim.underlying,
        underlying_symbol: sim.underlying,
        shortcode: sim.shortcode,
        date_start: sim.date_start,
        date_expiry: nowSec + 2,
        entry_spot: sim.entry_spot,
        entry_tick: sim.entry_spot,
        entry_tick_time: sim.date_start,
        exit_spot: isSold ? sim.exit_spot : undefined,
        exit_tick: isSold ? sim.exit_spot : undefined,
        exit_tick_time: isSold ? nowSec : undefined,
        transaction_ids: {
            buy: sim.buy_id,
            ...(isSold ? { sell: sim.sell_id } : {}),
        },
        status: isSold ? (sim.won ? 'won' : 'lost') : 'open',
        is_sold: isSold ? 1 : 0,
        is_expired: isSold ? 1 : 0,
        is_valid_to_sell: isSold ? 0 : 1,
    };
};

const settleSimulatedContract = (sim: SimulatedContractState) => {
    if (sim.settled) return;
    sim.settled = true;

    const done = open.get(sim.contract_id);
    if (!done) return;
    open.delete(sim.contract_id);
    simulatedContracts.delete(sim.contract_id);

    const updatedCfg = adjustRotMarketingBalance(sim.sell_price, sim.loginid);
    if (updatedCfg) {
        syncMarketingClientBalance(updatedCfg.balance, sim.loginid);
    }

    const soldPayload = buildSimulatedContractPayload(sim, true);
    bus.emit('bot.contract', soldPayload);
    positions.upsert(soldPayload);
    bus.emit('contract.status', { id: 'contract.sold', data: sim.sell_id, contract: soldPayload });
    bus.emit('ui.log.success', {
        log_type: sim.profit > 0 ? LogTypes.PROFIT : LogTypes.LOST,
        extra: { currency: sim.currency, profit: Number(sim.profit.toFixed(2)) },
    });
    nexus.endTrade();
    done({ contract_id: sim.contract_id, profit: sim.profit, won: sim.won });
};

const onContractUpdate = ({ data }: any) => {
    const c = data?.proposal_open_contract;
    if (data?.msg_type !== 'proposal_open_contract' || !c) return;
    const done = open.get(c.contract_id);
    if (!done) return;

    const sim = simulatedContracts.get(c.contract_id);
    if (sim) {
        if (!c.is_sold) {
            const livePayload = buildSimulatedContractPayload(sim, false);
            bus.emit('bot.contract', livePayload);
            positions.upsert(livePayload);
            return;
        }
        settleSimulatedContract(sim);
        return;
    }

    bus.emit('bot.contract', { accountID: nexus.getLoginid(), ...c });
    positions.upsert(c);
    if (!c.is_sold) return;

    open.delete(c.contract_id);
    if (data.subscription?.id) send({ forget: data.subscription.id });
    const profit = Number(c.sell_price) - Number(c.buy_price);
    bus.emit('contract.status', { id: 'contract.sold', data: c.transaction_ids?.sell, contract: c });
    bus.emit('ui.log.success', {
        log_type: profit > 0 ? LogTypes.PROFIT : LogTypes.LOST,
        extra: { currency: c.currency, profit: Number(profit.toFixed(2)) },
    });
    nexus.endTrade();
    done({ contract_id: c.contract_id, profit, won: profit > 0 });
};

export const dispatch = (req: TradeReq): Promise<TradeResult> => {
    if (!api_base.api) return Promise.resolve({ error: 'Not connected — log in first.' });
    if (demoGuard()) return Promise.resolve({ error: 'Demo limit reached. It resets in a few hours, or switch to a real account.' });
    if (wired_api !== api_base.api) {
        wired_api = api_base.api;
        api_base.api.onMessage().subscribe(onContractUpdate);
    }
    const currency = (api_base.account_info as any)?.currency || nexus.root?.client?.currency || 'USD';
    const marketingSession = getActiveMarketingSession();
    const stakeAmount = Number(req.maxPrice ?? req.stake);

    if (marketingSession) {
        const currentBalance = Number(marketingSession.cfg.balance ?? 0);
        if (!Number.isFinite(stakeAmount) || stakeAmount < MIN_STAKE) {
            const errMsg = `Minimum stake is ${MIN_STAKE.toFixed(2)} ${currency}.`;
            bus.emit('ui.log.notify', { className: 'error', message: errMsg, sound: 'error' });
            return Promise.resolve({ error: errMsg });
        }
        if (!Number.isFinite(currentBalance) || currentBalance <= 0 || currentBalance + 1e-9 < stakeAmount) {
            const errMsg = 'Insufficient balance to purchase this contract.';
            bus.emit('ui.log.notify', { className: 'error', message: errMsg, sound: 'error' });
            return Promise.resolve({ error: errMsg });
        }
    }

    nexus.beginTrade();
    bus.emit('contract.status', { id: 'contract.purchase_sent', data: req.stake });
    nexus.mirror({ ...req, currency });
    const pending = marketingSession
        ? Promise.resolve(createLocalMarketingBuyResponse(req, stakeAmount))
        : send({ buy: 1, price: stakeAmount, parameters: buyParameters(req, currency) });

    return pending.then(async (res: any) => {
        if (res?.error) {
            bus.emit('ui.log.notify', { className: 'error', message: res.error.message, sound: 'silent' });
            nexus.endTrade();
            return { error: res.error.message as string };
        }
        const buy = res?.buy;
        if (!buy) {
            nexus.endTrade();
            return { error: 'No purchase confirmation received' };
        }

        const numericContractId = Number(buy.contract_id);
        const numericBuyId = Number(buy.transaction_id) || Date.now();
        const buyPrice = Number(buy.buy_price ?? req.stake);
        const startTime = Number(buy.start_time) || Math.floor(Date.now() / 1000);

        if (marketingSession) {
            const afterStakeCfg = adjustRotMarketingBalance(-buyPrice, marketingSession.loginid);
            if (afterStakeCfg) {
                syncMarketingClientBalance(afterStakeCfg.balance, marketingSession.loginid);
            }

            enqueueRotBatchItem({
                req,
                buy,
                buyPrice,
                numericContractId,
                numericBuyId,
                startTime,
                currency,
                loginid: marketingSession.loginid,
                cfg: marketingSession.cfg,
            });
        }

        bus.emit('contract.status', { id: 'contract.purchase_received', data: buy.transaction_id, buy });
        bus.emit('ui.log.success', {
            log_type: LogTypes.PURCHASE,
            extra: { transaction_id: buy.transaction_id, buy_price: buyPrice, currency },
        });
        bus.emit('bot.contract', {
            accountID: nexus.getLoginid(),
            contract_id: buy.contract_id,
            buy_price: buyPrice,
            date_start: buy.start_time,
            contract_type: req.contract_type,
            underlying: req.symbol,
            shortcode: buy.shortcode,
            transaction_ids: { buy: buy.transaction_id },
            payout: buy.payout,
            currency,
            is_sold: 0,
        });
        positions.upsert({
            contract_id: buy.contract_id,
            contract_type: req.contract_type,
            underlying: req.symbol,
            buy_price: buyPrice,
            is_sold: 0,
        });
        return new Promise<TradeResult>(resolve => {
            open.set(numericContractId, resolve);
            if (!marketingSession) {
                send({ proposal_open_contract: 1, contract_id: buy.contract_id, subscribe: 1 });
            }
        });
    });
};
