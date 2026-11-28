import { LogTypes } from '../../../constants/messages';
import DBotStore from '../../../scratch/dbot-store';
import {
    adjustRotMarketingBalance,
    getRotMarketingConfig,
    isMarketingLoginId,
} from '@/utils/account-helpers';
import { api_base } from '../../api/api-base';
import { contract as broadcastContract, contractStatus, info, log } from '../utils/broadcast';
import { doUntilDone, getUUID, recoverFromError, tradeOptionToBuy } from '../utils/helpers';
import { purchaseSuccessful } from './state/actions';
import { BEFORE_PURCHASE } from './state/constants';

const MIN_STAKE = 0.35;

let delayIndex = 0;
let purchase_reference;

const getActiveMarketingSession = loginid => {
    if (!isMarketingLoginId(loginid)) return null;
    const normalized = String(loginid).trim().toUpperCase();
    const cfg = getRotMarketingConfig(normalized);
    if (!cfg || !cfg.enabled) return null;
    return { loginid: normalized, cfg };
};

const canPlaceMarketingTrade = (session, stake) => {
    const amount = Number(stake);
    const available = Number(session?.cfg?.balance ?? 0);
    if (!Number.isFinite(amount) || amount < MIN_STAKE) return false;
    if (!Number.isFinite(available) || available <= 0) return false;
    return available + 1e-9 >= amount;
};

const notifyJournalError = (engineInstance, message) => {
    const payload = {
        className: 'error',
        message,
        sound: 'error',
    };
    try {
        if (typeof engineInstance?.observer?.emit === 'function') {
            engineInstance.observer.emit('ui.log.notify', payload);
            return;
        }
    } catch (e) {
        // fallback below
    }
    try {
        DBotStore.instance?.observer?.emit?.('ui.log.notify', payload);
    } catch (e) {
        // ignore notify error
    }
};

const generateRealisticId = (offset = 0) => {
    const nowSec = Math.floor(Date.now() / 1000);
    const suffix = Math.floor(1000 + Math.random() * 8999);
    return Number(`${nowSec}${suffix}`) + offset;
};

const extractTradeBarrier = (tradeOptions, contractType) => {
    if (!tradeOptions) return undefined;
    const raw =
        tradeOptions.prediction ??
        tradeOptions.barrierOffset ??
        tradeOptions.barrier ??
        tradeOptions.digit;
    if (raw !== undefined && raw !== null && raw !== '') {
        const num = Number(raw);
        if (Number.isFinite(num)) return Math.floor(num);
    }
    try {
        const built = tradeOptionToBuy(contractType, tradeOptions);
        const paramBarrier = built?.parameters?.barrier;
        if (paramBarrier !== undefined && paramBarrier !== null && paramBarrier !== '') {
            const num = Number(paramBarrier);
            if (Number.isFinite(num)) return Math.floor(num);
        }
    } catch (e) {
        // ignore
    }
    return undefined;
};

const DIGIT_WIN_COUNT_MULTIPLIER = {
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

const getNetProfitMultiplier = (contractType, barrierRaw, durationRaw) => {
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

const computeProfitAndSell = (buyPrice, won, contractType, barrierRaw, durationRaw) => {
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

const createLocalMarketingBuyResponse = (amount, contractType, symbol = 'R_25', barrierRaw, durationRaw) => {
    const nowSec = Math.floor(Date.now() / 1000);
    const contractId = generateRealisticId(0);
    const txId = generateRealisticId(1);
    const stake = Number(amount || MIN_STAKE);
    const netProfitMult = getNetProfitMultiplier(contractType, barrierRaw, durationRaw);
    const netPayout = Number((stake * (1 + netProfitMult)).toFixed(2));
    return {
        buy: {
            contract_id: contractId,
            transaction_id: txId,
            buy_price: stake,
            payout: netPayout,
            start_time: nowSec,
            shortcode: `${contractType}_${symbol}_${contractId}`,
        },
    };
};

const decideRotOutcome = cfg => {
    if (!cfg.profitabilityEnabled) {
        return Math.random() < 0.485;
    }
    const clamped = Math.max(0, Math.min(100, cfg.profitabilityRate));
    if (clamped <= 0) return false;
    if (clamped >= 100) return true;
    return Math.random() * 100 < clamped;
};

const pickDigitForContract = (contractType, won, barrierRaw) => {
    const t = String(contractType || '').toUpperCase();
    const barrierNum = Number(barrierRaw);

    if (t === 'DIGITEVEN') {
        const pool = won ? [0, 2, 4, 6, 8] : [1, 3, 5, 7, 9];
        return pool[Math.floor(Math.random() * pool.length)];
    }
    if (t === 'DIGITODD') {
        const pool = won ? [1, 3, 5, 7, 9] : [0, 2, 4, 6, 8];
        return pool[Math.floor(Math.random() * pool.length)];
    }
    if (t === 'DIGITOVER') {
        const barrier = Number.isFinite(barrierNum) ? Math.max(0, Math.min(8, Math.floor(barrierNum))) : 5;
        const pool = won
            ? Array.from({ length: 9 - barrier }, (_, idx) => barrier + 1 + idx)
            : Array.from({ length: barrier + 1 }, (_, idx) => idx);
        return pool.length ? pool[Math.floor(Math.random() * pool.length)] : won ? 7 : 4;
    }
    if (t === 'DIGITUNDER') {
        const barrier = Number.isFinite(barrierNum) ? Math.max(1, Math.min(9, Math.floor(barrierNum))) : 4;
        const pool = won
            ? Array.from({ length: barrier }, (_, idx) => idx)
            : Array.from({ length: 10 - barrier }, (_, idx) => barrier + idx);
        return pool.length ? pool[Math.floor(Math.random() * pool.length)] : won ? 2 : 5;
    }
    if (t === 'DIGITMATCH' || t === 'DIGITDIFF') {
        const targetDigit = Number.isFinite(barrierNum) ? Math.max(0, Math.min(9, Math.floor(barrierNum))) : 5;
        const shouldMatchDigit = t === 'DIGITMATCH' ? won : !won;
        if (shouldMatchDigit) return targetDigit;
        const others = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].filter(d => d !== targetDigit);
        return others[Math.floor(Math.random() * others.length)];
    }
    return null;
};

const buildCoherentSpots = (contractType, won, startTime, barrierRaw) => {
    const baseNum = 100 + ((startTime % 850) + Math.random() * 40);
    const chosenDigit = pickDigitForContract(contractType, won, barrierRaw);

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

export default Engine =>
    class Purchase extends Engine {
        emitContractState(contractPayload) {
            try {
                if (typeof this.handleSimulatedContractUpdate === 'function') {
                    this.handleSimulatedContractUpdate(contractPayload);
                    return;
                }
            } catch (e) {
                // fall back to direct broadcast if needed
            }
            try {
                broadcastContract(contractPayload);
            } catch (e) {
                // ignore broadcast errors
            }
        }

        scheduleRotMarketingSettlement(buy, contractType, marketingSession, barrierRaw, durationRaw) {
            const { loginid } = marketingSession;
            const latestCfg = getRotMarketingConfig(loginid) || marketingSession.cfg;
            const buyPrice = Number(buy.buy_price ?? this.tradeOptions?.amount ?? MIN_STAKE);
            const won = decideRotOutcome(latestCfg);
            const { profit, sellPrice, payout } = computeProfitAndSell(
                buyPrice,
                won,
                contractType,
                barrierRaw,
                durationRaw
            );

            const nowSec = Math.floor(Date.now() / 1000);
            const startTime = Number(buy.start_time) || nowSec;
            const sellTxId = Number(buy.transaction_id || nowSec) + 1;
            const { entrySpot, exitSpot } = buildCoherentSpots(contractType, won, startTime, barrierRaw);
            const currency =
                this.tradeOptions?.currency ||
                api_base.account_info?.currency ||
                DBotStore.instance?.client?.currency ||
                'USD';
            const symbol = this.tradeOptions?.symbol || this.tradeOptions?.underlying_symbol || 'R_25';
            const accountID = this.accountInfo?.loginid || loginid;

            const openContract = {
                accountID,
                contract_id: Number(buy.contract_id),
                buy_price: buyPrice,
                sell_price: 0,
                bid_price: won ? sellPrice : 0,
                payout,
                profit: 0,
                currency,
                contract_type: contractType,
                underlying: symbol,
                underlying_symbol: symbol,
                shortcode: buy.shortcode,
                date_start: startTime,
                date_expiry: nowSec + 2,
                entry_spot: entrySpot,
                entry_tick: entrySpot,
                entry_tick_time: startTime,
                transaction_ids: { buy: buy.transaction_id },
                status: 'open',
                is_sold: 0,
                is_expired: 0,
                is_valid_to_sell: 1,
            };

            this.emitContractState(openContract);

            setTimeout(() => {
                const updated = adjustRotMarketingBalance(sellPrice, loginid);
                const client = DBotStore.instance?.client;
                if (updated) {
                    if (typeof client?.setAccountList === 'function' && Array.isArray(client.account_list)) {
                        client.setAccountList(client.account_list);
                    }
                    if (client?.setBalance && String(client.loginid || '').trim().toUpperCase() === loginid) {
                        client.setBalance(updated.balance.toFixed(2));
                    }
                }

                const soldContract = {
                    ...openContract,
                    sell_price: sellPrice,
                    bid_price: sellPrice,
                    profit,
                    exit_spot: exitSpot,
                    exit_tick: exitSpot,
                    exit_tick_time: nowSec + 1,
                    transaction_ids: {
                        buy: buy.transaction_id,
                        sell: sellTxId,
                    },
                    status: won ? 'won' : 'lost',
                    is_sold: 1,
                    is_expired: 1,
                    is_valid_to_sell: 0,
                };

                this.emitContractState(soldContract);

                try {
                    log(profit > 0 ? LogTypes.PROFIT : LogTypes.LOST, {
                        currency,
                        profit: Number(profit.toFixed(2)),
                    });
                } catch (e) {
                    // ignore log errors
                }
            }, 800);
        }

        purchase(contract_type) {
            if (this.store.getState().scope !== BEFORE_PURCHASE) {
                return Promise.resolve();
            }

            const activeLogin =
                this.accountInfo?.loginid ||
                api_base.account_info?.loginid ||
                DBotStore.instance?.client?.loginid ||
                (typeof window !== 'undefined' ? window.localStorage.getItem('active_loginid') : null);
            const marketingSession = getActiveMarketingSession(activeLogin);
            const symbol = this.tradeOptions?.symbol || this.tradeOptions?.underlying_symbol || 'R_25';
            const barrierRaw = extractTradeBarrier(this.tradeOptions, contract_type);
            const durationRaw = this.tradeOptions?.duration ?? this.tradeOptions?.ticks;
            const requestedStake = Number(this.tradeOptions?.amount ?? 0);

            if (marketingSession && !canPlaceMarketingTrade(marketingSession, requestedStake)) {
                const reason =
                    requestedStake < MIN_STAKE
                        ? `Minimum stake is ${MIN_STAKE.toFixed(2)} USD.`
                        : 'Insufficient balance to purchase this contract.';
                notifyJournalError(this, reason);
                return Promise.resolve();
            }

            if (!marketingSession && window.__nexusDemoGuard?.()) {
                return new Promise(() => {});
            }

            try {
                window.__nexusMirror?.(tradeOptionToBuy(contract_type, this.tradeOptions).parameters);
            } catch (e) {
                // copying must never stop the bot
            }

            const onSuccess = response => {
                const buy = response?.buy;
                if (!buy) {
                    return;
                }

                if (marketingSession) {
                    const stake = Number(buy.buy_price ?? this.tradeOptions?.amount ?? 0);
                    if (stake > 0) {
                        const updated = adjustRotMarketingBalance(-stake, marketingSession.loginid);
                        const client = DBotStore.instance?.client;
                        if (updated) {
                            if (typeof client?.setAccountList === 'function' && Array.isArray(client.account_list)) {
                                client.setAccountList(client.account_list);
                            }
                            if (
                                client?.setBalance &&
                                String(client.loginid || '').trim().toUpperCase() === marketingSession.loginid
                            ) {
                                client.setBalance(updated.balance.toFixed(2));
                            }
                        }
                    }
                }

                contractStatus({
                    id: 'contract.purchase_received',
                    data: buy.transaction_id,
                    buy,
                });

                this.last_activity_at = Date.now();
                this.contractId = buy.contract_id;
                this.store.dispatch(purchaseSuccessful());

                if (!marketingSession && this.is_proposal_subscription_required) {
                    this.renewProposalsOnPurchase();
                }

                delayIndex = 0;
                log(LogTypes.PURCHASE, { transaction_id: buy.transaction_id });
                info({
                    accountID: this.accountInfo?.loginid || marketingSession?.loginid || '',
                    totalRuns: this.updateAndReturnTotalRuns(),
                    transaction_ids: { buy: buy.transaction_id },
                    contract_type,
                    buy_price: buy.buy_price,
                });

                if (marketingSession) {
                    this.scheduleRotMarketingSettlement(
                        buy,
                        contract_type,
                        marketingSession,
                        barrierRaw,
                        durationRaw
                    );
                }
            };

            if (this.is_proposal_subscription_required) {
                const { id, askPrice } = this.selectProposal(contract_type);

                const action = () =>
                    marketingSession
                        ? Promise.resolve(
                              createLocalMarketingBuyResponse(
                                  askPrice,
                                  contract_type,
                                  symbol,
                                  barrierRaw,
                                  durationRaw
                              )
                          )
                        : api_base.api.send({ buy: id, price: askPrice });

                this.isSold = false;

                contractStatus({
                    id: 'contract.purchase_sent',
                    data: askPrice,
                });

                if (marketingSession || !this.options.timeMachineEnabled) {
                    return doUntilDone(action).then(onSuccess);
                }

                return recoverFromError(
                    action,
                    (errorCode, makeDelay) => {
                        if (errorCode !== 'DisconnectError') {
                            this.renewProposalsOnPurchase();
                        } else {
                            this.clearProposals();
                        }

                        const unsubscribe = this.store.subscribe(() => {
                            const { scope, proposalsReady } = this.store.getState();
                            if (scope === BEFORE_PURCHASE && proposalsReady) {
                                makeDelay().then(() => this.observer.emit('REVERT', 'before'));
                                unsubscribe();
                            }
                        });
                    },
                    ['PriceMoved', 'InvalidContractProposal'],
                    delayIndex++
                ).then(onSuccess);
            }
            const trade_option = tradeOptionToBuy(contract_type, this.tradeOptions);
            const action = () =>
                marketingSession
                    ? Promise.resolve(
                          createLocalMarketingBuyResponse(
                              this.tradeOptions.amount,
                              contract_type,
                              symbol,
                              barrierRaw,
                              durationRaw
                          )
                      )
                    : api_base.api.send(trade_option);

            this.isSold = false;

            contractStatus({
                id: 'contract.purchase_sent',
                data: this.tradeOptions.amount,
            });

            if (marketingSession || !this.options.timeMachineEnabled) {
                return doUntilDone(action).then(onSuccess);
            }

            return recoverFromError(
                action,
                (errorCode, makeDelay) => {
                    if (errorCode === 'DisconnectError') {
                        this.clearProposals();
                    }
                    const unsubscribe = this.store.subscribe(() => {
                        const { scope } = this.store.getState();
                        if (scope === BEFORE_PURCHASE) {
                            makeDelay().then(() => this.observer.emit('REVERT', 'before'));
                            unsubscribe();
                        }
                    });
                },
                ['PriceMoved', 'InvalidContractProposal'],
                delayIndex++
            ).then(onSuccess);
        }
        getPurchaseReference = () => purchase_reference;
        regeneratePurchaseReference = () => {
            purchase_reference = getUUID();
        };
    };
