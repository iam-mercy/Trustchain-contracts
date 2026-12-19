/**
 * Typed SDK client for DeliveryContract
 */

import * as DeliveryTypes from '../types/delivery.types';
import { ContractInvokeOptions } from '../types/common.types';
import { ContractInvoker, address, bool, map, string, symbol, u32, u64 } from './invoker';

export class DeliveryClient {
  private readonly invoker: ContractInvoker;
  private identityInvoker?: ContractInvoker;
  private readonly defaultOptions: ContractInvokeOptions;

  constructor(contractId: string, options: ContractInvokeOptions = {}) {
    this.defaultOptions = { ...options };
    this.invoker = new ContractInvoker(contractId, options);
    if (options.identityContractId) {
      this.identityInvoker = new ContractInvoker(options.identityContractId, options);
    }
  }

  /**
   * Resolve the effective source account for admin operations using the same
   * defaults-and-overrides model as ContractInvoker: per-call options take
   * precedence over constructor defaults.
   */
  private resolveAdminSourceAccount(options?: ContractInvokeOptions): string {
    const sourceAccount = options?.sourceAccount ?? this.defaultOptions.sourceAccount;
    if (!sourceAccount) {
      throw new Error('Admin operation requires a sourceAccount (constructor default or options.sourceAccount)');
    }
    return sourceAccount;
  }

  /**
   * Initialize the delivery contract with escrow and identity contract addresses.
   *
   * Initialization and integration configuration are submitted as two separate
   * transactions. This method is resumable: it queries the current contract
   * state first so that a retry after a partial failure (e.g. the second
   * transaction failing) does not re-invoke `init` and hit `AlreadyInitialized`.
   */
  async init(
    escrowContractId: string,
    identityContractId: string,
    options?: ContractInvokeOptions
  ): Promise<void> {
    const admin = this.resolveAdminSourceAccount(options);
    const effectiveOptions: ContractInvokeOptions = { ...options, sourceAccount: admin };
    this.identityInvoker = new ContractInvoker(identityContractId, effectiveOptions);

    const status = await this.getInitializationStatus(effectiveOptions);

    if (!status.initialized) {
      await this.invoker.call('init', [address(admin), address(escrowContractId)], effectiveOptions);
    }

    if (!status.identityConfigured) {
      await this.invoker.call(
        'set_identity_reputation_contract',
        [address(admin), address(identityContractId)],
        effectiveOptions
      );
    }
  }

  /**
   * Query the current initialization state of the delivery contract so that
   * initialization can be resumed without redeploying or reinitializing.
   */
  async getInitializationStatus(
    options?: ContractInvokeOptions
  ): Promise<DeliveryTypes.DeliveryInitializationStatus> {
    const escrowContract = await this.getEscrowContract(options);
    const identityContract = await this.getIdentityReputationContract(options);
    return {
      initialized: escrowContract !== null,
      escrowContract,
      identityConfigured: identityContract !== null,
      identityContract,
    };
  }

  /**
   * Resume integration configuration after a partial initialization. Safe to
   * call repeatedly; only submits `set_identity_reputation_contract` when the
   * identity contract is not yet wired.
   */
  async configureIdentityReputationContract(
    identityContractId: string,
    options?: ContractInvokeOptions
  ): Promise<void> {
    const admin = this.resolveAdminSourceAccount(options);
    const effectiveOptions: ContractInvokeOptions = { ...options, sourceAccount: admin };
    this.identityInvoker = new ContractInvoker(identityContractId, effectiveOptions);
    const status = await this.getInitializationStatus(effectiveOptions);
    if (status.identityConfigured) {
      return;
    }
    await this.invoker.call(
      'set_identity_reputation_contract',
      [address(admin), address(identityContractId)],
      effectiveOptions
    );
  }

  /**
   * Set the identity reputation contract address (admin only)
   */
  async setIdentityReputationContract(
    identityContractId: string,
    options?: ContractInvokeOptions
  ): Promise<void> {
    const admin = this.resolveAdminSourceAccount(options);
    const effectiveOptions: ContractInvokeOptions = { ...options, sourceAccount: admin };
    this.identityInvoker = new ContractInvoker(identityContractId, effectiveOptions);
    await this.invoker.call(
      'set_identity_reputation_contract',
      [address(admin), address(identityContractId)],
      effectiveOptions
    );
  }

  /**
   * Set the escrow contract address (admin only)
   */
  async setEscrowContract(
    escrowContractId: string,
    options?: ContractInvokeOptions
  ): Promise<void> {
    const admin = this.resolveAdminSourceAccount(options);
    const effectiveOptions: ContractInvokeOptions = { ...options, sourceAccount: admin };
    await this.invoker.call(
      'set_escrow_contract',
      [address(admin), address(escrowContractId)],
      effectiveOptions
    );
  }

  async confirmEscrowContract(options?: ContractInvokeOptions): Promise<void> {
    await this.invoker.call('confirm_escrow_contract', [], options);
  }

  /**
   * Create a new delivery. The authoritative delivery ID is allocated by the
   * contract (DeliveryCounter) and returned; callers do not supply an ID.
   */
  async createDelivery(
    params: DeliveryTypes.CreateDeliveryParams,
    options?: ContractInvokeOptions
  ): Promise<bigint> {
    const metadata = encodeDeliveryMetadata(params.metadata);
    return BigInt(String(await this.invoker.call('create_delivery', [address(params.sender), address(params.recipient), metadata], options)));
  }

  /**
   * Create multiple deliveries in a single batch. IDs are allocated by the
   * contract and returned in order.
   */
  async createDeliveriesBatch(
    params: DeliveryTypes.CreateDeliveriesBatchParams,
    options?: ContractInvokeOptions
  ): Promise<bigint[]> {
    const metadatas = params.deliveries.map((delivery) =>
      encodeDeliveryMetadata(delivery.metadata)
    );
    const result = await this.invoker.call(
      'create_deliveries_batch',
      [address(params.sender), address(params.recipient), metadatas],
      options
    );
    return decodeIds(result);
  }

  /**
   * Assign a driver to a delivery
   */
  async assignDriver(
    params: DeliveryTypes.AssignDriverParams,
    options?: ContractInvokeOptions
  ): Promise<void> {
    await this.invoker.call('assign_driver', [address(params.caller), u64(params.deliveryId), address(params.driver)], options);
  }

  /**
   * Confirm that a delivery has been completed
   */
  async confirmDelivery(
    params: DeliveryTypes.ConfirmDeliveryParams,
    options?: ContractInvokeOptions
  ): Promise<void> {
    await this.invoker.call('confirm_delivery', [address(params.caller), u64(params.deliveryId)], options);
  }

  /**
   * Cancel a delivery
   */
  async cancelDelivery(
    params: DeliveryTypes.CancelDeliveryParams,
    options?: ContractInvokeOptions
  ): Promise<void> {
    await this.invoker.call('cancel_delivery', [address(params.caller), u64(params.deliveryId)], options);
  }

  /**
   * Reclaim a delivery whose underlying escrow has expired. Invokes the
   * escrow contract's `reclaim_expired_escrow` and, on success, transitions
   * the local delivery record to Cancelled. Callable by anyone once the
   * escrow is eligible for reclaim (no caller authorization is required by
   * the contract).
   */
  async reclaimDeliveryExpiredEscrow(
    deliveryId: bigint,
    options?: ContractInvokeOptions
  ): Promise<void> {
    await this.invoker.call('reclaim_delivery_expired_escrow', [u64(deliveryId)], options);
  }

  /**
   * Mark a delivery as in transit
   */
  async markInTransit(
    params: DeliveryTypes.MarkInTransitParams,
    options?: ContractInvokeOptions
  ): Promise<void> {
    await this.invoker.call('mark_in_transit', [address(params.caller), u64(params.deliveryId)], options);
  }

  /**
   * Update metadata for a Pending delivery. Only the original sender may call
   * this, and only while the delivery is s

/* … truncated 774 chars — edit only what you need near the top … */
