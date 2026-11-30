import { getRoundedNumber } from '@/components/shared';
import { api_base } from '../../api/api-base';
import { contract as broadcastContract, contractStatus } from '../utils/broadcast';
import { openContractReceived, sell } from './state/actions';

const resolveAccountId = () => {
    try {
        return (
            api_base.account_info?.loginid ||
            (typeof localStorage !== 'undefined' ? localStorage.getItem('active_loginid') : '') ||
            ''
        );
    } catch {
        return api_base.account_info?.loginid || '';
    }
};

export default Engine =>
    class OpenContract extends Engine {
        observeOpenContract() {
            if (!api_base.api || typeof api_base.api.onMessage !== 'function') return;

            const handleMessage = payload => {
                const data = payload?.data;
                if (!data || data.msg_type !== 'proposal_open_contract') return;

                const contract = data.proposal_open_contract;
                if (!contract || contract.contract_id === undefined || contract.contract_id === null) return;

                const accountID = resolveAccountId();

                // Turbo mode: contracts released from the engine's single-contract lock are tracked here.
                if (this.turbo_contracts?.has(contract.contract_id)) {
                    broadcastContract({ accountID, ...contract });
                    if (contract.is_sold) {
                        this.turbo_contracts.delete(contract.contract_id);
                        if (typeof this.updateTotals === 'function') {
                            this.updateTotals(contract);
                        }
                        contractStatus({
                            id: 'contract.sold',
                            data: contract.transaction_ids?.sell,
                            contract,
                        });
                    }
                    return;
                }

                if (!this.expectedContractId(contract.contract_id)) {
                    return;
                }

                this.setContractFlags(contract);
                this.data = this.data || {};
                this.data.contract = contract;

                broadcastContract({ accountID, ...contract });

                if (this.isSold) {
                    this.contractId = '';
                    if (this.transaction_recovery_timeout) {
                        clearTimeout(this.transaction_recovery_timeout);
                    }
                    if (typeof this.updateTotals === 'function') {
                        this.updateTotals(contract);
                    }
                    contractStatus({
                        id: 'contract.sold',
                        data: contract.transaction_ids?.sell,
                        contract,
                    });

                    if (typeof this.afterPromise === 'function') {
                        const resolveAfter = this.afterPromise;
                        this.afterPromise = null;
                        resolveAfter();
                    }

                    this.store?.dispatch?.(sell());
                } else {
                    this.store?.dispatch?.(openContractReceived());
                }
            };

            const subscription = api_base.api.onMessage().subscribe(handleMessage);
            if (subscription && typeof api_base.pushSubscription === 'function') {
                api_base.pushSubscription(subscription);
            }
        }

        waitForAfter() {
            return new Promise(resolve => {
                this.afterPromise = resolve;
            });
        }

        setContractFlags(contract = {}) {
            const { is_expired, is_valid_to_sell, is_sold, entry_tick } = contract;

            this.isSold = Boolean(is_sold);
            this.isSellAvailable = !this.isSold && Boolean(is_valid_to_sell);
            this.isExpired = Boolean(is_expired);
            this.hasEntryTick = Boolean(entry_tick);
        }

        expectedContractId(contractId) {
            return Boolean(this.contractId && contractId !== undefined && contractId === this.contractId);
        }

        getSellPrice() {
            const current = this.data?.contract;
            if (!current) return 0;
            const { bid_price: bidPrice, buy_price: buyPrice, currency } = current;
            return getRoundedNumber(Number(bidPrice || 0) - Number(buyPrice || 0), currency);
        }
    };
