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

const MIN_STAKE = 0.35;
const open = new Map<number, (r: TradeResult) => void>();
const simulatedContracts = new Map<number, any>();
let wired_api: unknown = null;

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

const getNetProfitMultiplier = (contractType: string, barrierRaw?: unknown, durationRaw?: unknown): number => {
    const t = String(contractType || '').toUpperCase();
    const ticks = Math.max(2, Math.min(10, Math.floor(Number(durationRaw) || 5)));
    if (t === 'DIGITEVEN' || t === 'DIGITODD' || t === 'CALL' || t === 'PUT') return 0.82;
    if (t === 'DIGITMATCH') return 8.25;
    if (t === 'DIGITDIFF') return 0.07;
    if (t === 'RUNHIGH' || t === 'RUNLOW') return Number((0.75 + (ticks - 2) * 0.22).toFixed(2));
    const b = Number(barrierRaw);
    if (t === 'DIGITOVER') {
        const winCount = Math.max(1, Math.min(9, 9 - (Number.isFinite(b) ? Math.floor(b) : 5)));
        return Number(((9 / winCount) * 0.92).toFixed(2));
    }
    if (t === 'DIGITUNDER') {
        const winCount = Math.max(1, Math.min(9, Number.isFinite(b) ? Math.floor(b) : 4));
        return Number(((9 / winCount) * 0.92).toFixed(2));
    }
    return 0.82;
};

const decideWin = (cfg: RotMarketingConfig): boolean => {
    if (!cfg.profitabilityEnabled) return Math.random() < 0.485;
    const rate = Math.max(0, Math.min(100, Number(cfg.profitabilityRate || 0)));
    return Math.random() * 100 < rate;
};

const settleSimulatedContract = (sim: any) => {
    if (!sim || sim.settled) return;
    sim.settled = true;

    const done = open.get(sim.contract_id);
    if (!done) return;
    open.delete(sim.contract_id);
    simulatedContracts.delete(sim.contract_id);

    const updatedCfg = adjustRotMarketingBalance(sim.sell_price, sim.loginid);
    if (updatedCfg) {
        syncMarketingClientBalance(updatedCfg.balance, sim.loginid);
    }

    const soldPayload = {
        ...sim,
        sell_price: sim.sell_price,
        bid_price: sim.sell_price,
        profit: sim.profit,
        exit_spot: sim.exit_spot,
        exit_tick: sim.exit_spot,
        exit_tick_time: Math.floor(Date.now() / 1000),
        transaction_ids: { buy: sim.buy_id, sell: sim.sell_id },
        status: sim.won ? 'won' : 'lost',
        is_sold: 1,
        is_expired: 1,
        is_valid_to_sell: 0,
    };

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

/** Same payload shape the trade engine broadcasts for every proposal_open_contract update. */
const onContractUpdate = ({ data }: any) => {
    const c = data?.proposal_open_contract;
    if (data?.msg_type !== 'proposal_open_contract' || !c) return;
    const done = open.get(c.contract_id);
    if (!done) return;

    const sim = simulatedContracts.get(c.contract_id);
    if (sim) {
        if (!c.is_sold) {
            bus.emit('bot.contract', sim);
            positions.upsert(sim);
            return;
        }
        settleSimulatedContract(sim);
        return;
    }

    bus.emit('bot.contract', { accountID: nexus.getLoginid(), ...c }); // -> Summary + Transactions
    positions.upsert(c);
    if (!c.is_sold) return;

    open.delete(c.contract_id);
    if (data.subscription?.id) send({ forget: data.subscription.id });
    const profit = Number(c.sell_price) - Number(c.buy_price);
    bus.emit('contract.status', { id: 'contract.sold', data: c.transaction_ids?.sell, contract: c });
    bus.emit('ui.log.success', {
        log_type: profit > 0 ? LogTypes.PROFIT : LogTypes.LOST,
        extra: { currency: c.currency, profit: Number(profit.toFixed(2)) },
    }); // -> Journal
    nexus.endTrade();
    done({ contract_id: c.contract_id, profit, won: profit > 0 });
};

/**
 * THE single entry point for every trade placed outside Bot Builder. It follows the exact event sequence the
 * trade engine uses (Purchase.js + OpenContract.js), so the trade shows up in Summary, Transactions and Journal
 * as if the bot had placed it. The buy request is sent synchronously (no awaits before it).
 */
export const dispatch = (req: TradeReq): Promise<TradeResult> => {
    if (!api_base.api) return Promise.resolve({ error: 'Not connected — log in first.' });
    if (demoGuard()) return Promise.resolve({ error: 'Demo limit reached. It resets in a few hours, or switch to a real account.' });
    if (wired_api !== api_base.api) {
        wired_api = api_base.api; // re-wire after account switches / reconnects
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
    nexus.mirror({ ...req, currency }); // copy-trading followers get the identical order

    const nowSec = Math.floor(Date.now() / 1000);
    const localContractId = Number(`${nowSec}${Math.floor(1000 + Math.random() * 8999)}`);
    const localBuyId = localContractId + 1;
    const mult = getNetProfitMultiplier(req.contract_type, (req as any).barrier, req.duration);

    const pending = marketingSession
        ? Promise.resolve({
              buy: {
                  contract_id: localContractId,
                  transaction_id: localBuyId,
                  buy_price: stakeAmount,
                  payout: Number((stakeAmount * (1 + mult)).toFixed(2)),
                  start_time: nowSec,
                  shortcode: `${req.contract_type}_${req.symbol}_${localContractId}`,
              },
          })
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
        const numericBuyId = Number(buy.transaction_id) || localBuyId;
        const buyPrice = Number(buy.buy_price ?? req.stake);

        if (marketingSession) {
            const afterStake = adjustRotMarketingBalance(-buyPrice, marketingSession.loginid);
            if (afterStake) syncMarketingClientBalance(afterStake.balance, marketingSession.loginid);

            const won = decideWin(marketingSession.cfg);
            const profit = won
                ? Number((buyPrice * mult).toFixed(2))
                : Number((-Math.abs(buyPrice)).toFixed(2));
            const sellPrice = won ? Number((buyPrice + profit).toFixed(2)) : 0;
            const entrySpot = (100 + ((nowSec % 800) + Math.random() * 20)).toFixed(2);
            const exitSpot = (Number(entrySpot) + (won ? 0.34 : -0.34)).toFixed(2);

            const sim = {
                accountID: marketingSession.loginid,
                loginid: marketingSession.loginid,
                contract_id: numericContractId,
                buy_id: numericBuyId,
                sell_id: numericBuyId + 1,
                buy_price: buyPrice,
                sell_price: 0,
                bid_price: won ? sellPrice : 0,
                payout: sellPrice,
                profit: 0,
                currency,
                contract_type: req.contract_type,
                underlying: req.symbol,
                underlying_symbol: req.symbol,
                shortcode: buy.shortcode,
                date_start: nowSec,
                date_expiry: nowSec + 2,
                entry_spot: entrySpot,
                entry_tick: entrySpot,
                entry_tick_time: nowSec,
                exit_spot: exitSpot,
                transaction_ids: { buy: numericBuyId },
                status: 'open',
                is_sold: 0,
                is_expired: 0,
                is_valid_to_sell: 1,
                won,
                settled: false,
            };
            simulatedContracts.set(numericContractId, sim);
            setTimeout(() => settleSimulatedContract(simulatedContracts.get(numericContractId)), 850);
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
