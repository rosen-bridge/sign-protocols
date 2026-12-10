import * as wasm from 'ergo-lib-wasm-nodejs';

import { AbstractLogger, DummyLogger } from '@rosen-bridge/abstract-logger';
import { Communicator } from '@rosen-bridge/communication';
import { GuardDetection } from '@rosen-bridge/detection';
import { Semaphore } from '@rosen-bridge/semaphore';

import packageJson from '../package.json' with { type: 'json' };
import {
  turnStartDelay as defaultTurnStartDelay,
  turnTime as defaultTurnTime,
} from './const';
import { MultiSigUtils } from './multiSigUtils';
import {
  CommitmentHashPayload,
  ErgoMultiSigConfig,
  GenerateCommitmentPayload,
  InitiateSignPayload,
  LockPayload,
  MessageType,
  RevealPayload,
  SignedTxPayload,
  Signer,
  SignPayload,
  TxQueued,
} from './types';

/**
 * Coordinates Ergo multi-sig rounds. The guard with the current turn
 * (coordinator) drives a commit-reveal flow so that no nonce point or simulated
 * proof can be chosen after another nonce point is known:
 * generateCommitment -> commitmentHash (hash and positions) -> lock (signer set and
 * simulated proofs) -> reveal (commitment) -> initiateSign -> sign -> signedTx.
 */
export class MultiSigHandler extends Communicator {
  /**
   * version of the ergo multi-sig protocol's message envelope and semantics,
   * tied to this package's own version
   */
  protected readonly protocolVersion = packageJson.version;
  protected logger: AbstractLogger;
  private readonly multiSigUtilsInstance: MultiSigUtils;
  private readonly transactions: Map<string, TxQueued>;
  private readonly secret: Uint8Array;
  private readonly txSignTimeout: number;
  private readonly turnTime: number;
  private readonly turnStartDelay: number;
  private prover?: wasm.Wallet;
  private semaphore = new Semaphore(1);
  private guardDetection: GuardDetection;
  private publicKey?: string;
  private ergoGuardPks: Array<string>;

  constructor(config: ErgoMultiSigConfig) {
    super(
      config.logger ? config.logger : new DummyLogger(),
      config.messageEnc,
      config.submit,
      config.commGuardsPk,
    );

    this.logger = config.logger ? config.logger : new DummyLogger();
    this.transactions = new Map<string, TxQueued>();
    this.secret = Uint8Array.from(Buffer.from(config.secretHex, 'hex'));
    this.txSignTimeout = config.txSignTimeout;
    this.turnTime = (config.turnTime ?? defaultTurnTime) * 1000;
    this.turnStartDelay =
      (config.turnStartDelay ?? defaultTurnStartDelay) * 1000;
    if (this.turnStartDelay >= this.turnTime)
      throw Error('MultiSig turn start delay must be shorter than turn time');
    this.multiSigUtilsInstance = config.multiSigUtilsInstance;
    this.ergoGuardPks = config.ergoGuardPks ?? [];
    this.guardDetection = config.guardDetection;
  }

  /**
   * getting all peers without initializing IDs
   */
  peers = (): Signer[] => {
    return this.ergoGuardPks.map((pub) => ({ pub }));
  };

  /**
   * getting all peers with their IDs (if they are active, otherwise undefined) alongside their Ergo public keys
   */
  peersWithIds = async (): Promise<Signer[]> => {
    const activeGuards = await this.guardDetection.activeGuards();

    return this.ergoGuardPks.map((ergoPk, index) => {
      const commPk = activeGuards.find((g) => g.index === index);
      return { pub: ergoPk, id: commPk?.peerId };
    });
  };

  /**
   * getting the current turn index
   */
  public getCurrentTurnInd = (): number => {
    // every turnTime the turn changes to the next guard
    return (
      Math.floor(new Date().getTime() / this.turnTime) % this.guardPks.length
    );
  };

  /**
   * check if this guard can start a round: it must be its turn and the start
   * delay of the turn must be over, so that guards with slightly delayed
   * clocks also see the new turn when a round starts
   * @param waitForStartDelay wait for the remaining start delay of the turn
   * instead of returning false
   * @returns true if this guard can start a round
   */
  protected canStartRound = async (
    waitForStartDelay: boolean,
  ): Promise<boolean> => {
    if (!(await this.isMyTurn())) return false;
    const elapsedTime = new Date().getTime() % this.turnTime;
    const remainingDelay = Math.max(this.turnStartDelay - elapsedTime, 0);
    if (remainingDelay > 0) {
      if (!waitForStartDelay) return false;
      this.logger.debug(
        `Waiting [${remainingDelay}] ms for the start delay of the turn before starting a round.`,
      );
      await new Promise((resolve) => setTimeout(resolve, remainingDelay));
    }
    return true;
  };

  /**
   * getting id for the guard with the current turn, undefined if not active
   */
  public getCurrentTurnId = async (): Promise<string | undefined> => {
    try {
      const activeGuards = await this.guardDetection.activeGuards();
      const turnIndex = this.getCurrentTurnInd();
      const guard = activeGuards.find((g) => g.index === turnIndex);
      return guard?.peerId;
    } catch {
      return undefined;
    }
  };

  /**
   * checks if it's this peer's turn to sign
   */
  public isMyTurn = async (): Promise<boolean> => {
    const myCommIndex = await this.getIndex();
    return myCommIndex === this.getCurrentTurnInd();
  };

  /**
   * checks if peers initiated using guards public keys, throws error if not
   */
  peersMustBeInitialized = (): void => {
    if (this.peers().length === 0)
      throw Error(
        `Cannot proceed MultiSig action, public keys are not provided yet`,
      );
  };

  private derivePublicKey = (): void => {
    const secret = wasm.SecretKey.dlog_from_bytes(this.secret);
    this.publicKey = Buffer.from(secret.get_address().content_bytes()).toString(
      'hex',
    );
  };

  /**
   * getting this guard's public key
   */
  getPk = (): string => {
    if (!this.publicKey) {
      this.derivePublicKey();
    }
    if (!this.publicKey) {
      throw Error('Cannot derive public key in MultiSig');
    }
    return this.publicKey;
  };

  /**
   * get a transaction object from queued transactions.
   * @param txId transaction id to get
   */
  getQueuedTransaction = (
    txId: string,
  ): Promise<{ transaction: TxQueued; release: () => void }> => {
    return this.semaphore.acquire().then((release) => {
      try {
        const transaction = this.transactions.get(txId);
        if (transaction) return { transaction, release };
        const newTransaction: TxQueued = {
          boxes: [],
          dataBoxes: [],
          signs: {},
          commitments: {},
          commitmentHashes: {},
          createTime: new Date().getTime(),
          requiredSigner: 0,
          coordinator: -1,
        };
        this.transactions.set(txId, newTransaction);
        return { transaction: newTransaction, release };
      } catch (e) {
        release();
        throw e;
      }
    });
  };

  /**
   * clean the transaction state
   * @param transaction transaction to clean
   */
  private cleanTxState = (transaction: TxQueued) => {
    // a commitment secret belongs to the round it was generated for
    transaction.secret = undefined;
    transaction.coordinator = -1;
    transaction.simulatedBag = wasm.TransactionHintsBag.empty();
    transaction.commitments = {};
    transaction.commitmentHashes = {};
    transaction.ownCommitmentHash = undefined;
    transaction.lock = undefined;
    transaction.signs = {};
  };

  /**
   * check that a lock payload is well-formed: committed indexes are distinct
   * valid peer indexes, one commitment hash per index, exactly the required
   * number of signers, and one simulated commitment and proof for each of the
   * other guards (the contents of the hashes and simulated data are not checked)
   * @param payload lock payload
   * @param peersCount number of peers
   * @param requiredSigner number of required signers
   */
  private isValidCommittedSet = (
    payload: LockPayload,
    peersCount: number,
    requiredSigner: number,
  ): boolean => {
    const { committedInds, commitmentHashes, simulated, simulatedProofs } =
      payload;
    return (
      Array.isArray(committedInds) &&
      Array.isArray(commitmentHashes) &&
      committedInds.length === requiredSigner &&
      commitmentHashes.length === committedInds.length &&
      new Set(committedInds).size === committedInds.length &&
      committedInds.every(
        (ind) => Number.isInteger(ind) && ind >= 0 && ind < peersCount,
      ) &&
      Array.isArray(simulated) &&
      Array.isArray(simulatedProofs) &&
      simulated.length === peersCount - committedInds.length &&
      simulatedProofs.length === simulated.length
    );
  };

  /**
   * begin sign a multi-sig transaction.
   * @param tx reduced transaction for multi-sig transaction
   * @param requiredSign number of required signs
   * @param boxes input boxes for transaction
   * @param dataBoxes data input boxes for transaction
   */
  public sign = (
    tx: wasm.ReducedTransaction,
    requiredSign: number,
    boxes: Array<wasm.ErgoBox>,
    dataBoxes?: Array<wasm.ErgoBox>,
  ): Promise<wasm.Transaction> => {
    this.peersMustBeInitialized();
    return new Promise<wasm.Transaction>((resolve, reject) => {
      const txId = tx.unsigned_tx().id().to_str();
      this.getQueuedTransaction(txId)
        .then(async ({ transaction, release }) => {
          try {
            transaction.tx = tx;
            transaction.boxes = boxes;
            transaction.dataBoxes = dataBoxes ? dataBoxes : [];
            transaction.resolve = resolve;
            transaction.reject = reject;
            transaction.requiredSigner = requiredSign;
          } finally {
            this.logger.debug(
              `Releasing semaphore after queuing tx [${txId}] for signing`,
            );
            release();
          }
          if (await this.canStartRound(true))
            await this.handleMyTurnForTx(txId);
        })
        .catch((e) => {
          this.logger.error(`Error in signing MultiSig transaction: ${e}`);
          this.logger.error(e.stack);
          reject(e);
        });
    });
  };

  /**
   * check if message is in sign
   * @param txId transaction id
   */
  public isInSign = async (txId: string): Promise<boolean> => {
    const tx = this.transactions.get(txId);
    return tx !== undefined;
  };

  /**
   * getting prover that makes with guard secrets
   */
  private getProver = (): wasm.Wallet => {
    if (!this.prover) {
      const secret = wasm.SecretKey.dlog_from_bytes(this.secret);
      const secretKeys = new wasm.SecretKeys();
      secretKeys.add(secret);
      this.prover = wasm.Wallet.from_secrets(secretKeys);
    }
    if (this.prover) return this.prover;
    throw Error('Cannot create prover in MultiSig');
  };

  /**
   * generating commitment for transaction in the queue by id and send its hash to the coordinator.
   * The commitment itself stays secret until the coordinator locks the signer set (see `handleLock`).
   * @param txId transaction id to generate commitment for
   * @param coordinatorIndex the index of the coordinator (undefined if self-initiated as coordinator)
   * @returns true if a new commitment is generated
   */
  generateCommitment = async (
    txId: string,
    coordinatorIndex?: number,
  ): Promise<boolean> => {
    // only the guard with the current turn may request commitments
    const currentTurn = this.getCurrentTurnInd();
    if (coordinatorIndex !== undefined && coordinatorIndex !== currentTurn) {
      this.logger.debug(
        `Received generate commitment for tx [${txId}] from guard [${coordinatorIndex}] but it's not that guard's turn. The correct turn is [${currentTurn}].`,
      );
      return false;
    }
    // If this is a request from a coordinator, set them as the coordinator for this tx
    // otherwise it is self-initiated, and we are the coordinator
    const coordinator = coordinatorIndex ?? (await this.getIndex());

    let commitmentHashPayload: CommitmentHashPayload | undefined;
    const release = await this.semaphore.acquire();
    try {
      const transaction = this.transactions.get(txId);
      if (!transaction || !transaction.tx) {
        this.logger.debug(
          `Skipped generating commitment for tx [${txId}] because the transaction is not in the queue.`,
        );
        return false;
      }
      // the turn may have changed while waiting for the semaphore
      const turnAfterWait = this.getCurrentTurnInd();
      if (coordinator !== turnAfterWait) {
        this.logger.debug(
          `Skipped generating commitment for tx [${txId}] for coordinator [${coordinator}] because the turn changed to [${turnAfterWait}].`,
        );
        return false;
      }
      // a concurrent call has already started this guard's round
      if (
        coordinatorIndex === undefined &&
        transaction.coordinator === coordinator
      ) {
        this.logger.debug(
          `Skipped generating commitment for tx [${txId}] because this guard has already started a round for it.`,
        );
        return false;
      }

      // Clean state if coordinator changed
      if (transaction.coordinator !== coordinator) {
        this.cleanTxState(transaction);
      }

      const secret =
        this.getProver().generate_commitments_for_reduced_transaction(
          transaction.tx,
        );
      // set the coordinator only after generation succeeds, so a failed
      // self-initiated round can be retried
      transaction.coordinator = coordinator;
      transaction.secret = secret;
      // a new commitment generation never inherits a lock of an older one
      transaction.lock = undefined;

      // publishable commitment
      const myPub = this.getPk();
      const publishCommitments = MultiSigUtils.toReducedPublishedCommitments(
        secret,
        myPub,
      );
      const commitmentHash = MultiSigUtils.commitmentHash(publishCommitments);
      const positions = MultiSigUtils.commitmentPositions(publishCommitments);
      transaction.commitments[myPub] = publishCommitments;
      transaction.ownCommitmentHash = commitmentHash;
      if (coordinatorIndex === undefined) {
        transaction.commitmentHashes[myPub] = {
          hash: commitmentHash,
          positions,
        };
      }
      commitmentHashPayload = { txId, commitmentHash, positions };
    } finally {
      this.logger.debug(
        `Releasing semaphore after generating commitment for tx [${txId}]`,
      );
      release();
    }

    // Send commitment hash to the coordinator if this was requested by another peer
    if (coordinatorIndex !== undefined) {
      const coordinatorId = (await this.peersWithIds()).find(
        (p, i) => i === coordinatorIndex,
      )?.id;
      if (coordinatorId) {
        this.logger.debug(
          `New commitment generated for tx [${txId}]. Sending its hash to coordinator (index: ${coordinatorIndex})...`,
        );
        await this.sendMessage(
          MessageType.CommitmentHash,
          commitmentHashPayload,
          [coordinatorId],
          this.getDate(),
        );
      }
    } else {
      this.logger.debug(
        `Commitment generated for tx [${txId}] by coordinator (self, index: ${coordinator}).`,
      );
    }
    return true;
  };

  /**
   * handle commitment hash messages from other guards (coordinator only).
   * When enough hashes are received, it locks the signer set together with
   * the simulated proofs of the absent guards, before any commitment is revealed.
   * The simulation uses only random stand-ins for the real commitments.
   * @param sender sender of this commitment hash
   * @param payload commitment hash and positions
   * @param index index of the guard that sent the commitment hash
   */
  handleCommitmentHash = async (
    sender: string,
    payload: CommitmentHashPayload,
    index: number,
  ): Promise<void> => {
    if (!payload.txId) return;
    const pub = this.ergoGuardPks[index];
    let lockPayload: LockPayload | undefined;
    let toSendPeers: string[] = [];

    const { transaction, release } = await this.getQueuedTransaction(
      payload.txId,
    );
    try {
      if (transaction.tx === undefined) {
        this.logger.debug(
          `Received commitment hash for tx [${payload.txId}] but the transaction is not properly in the queue yet.`,
        );
        return;
      }

      // Check if I'm the coordinator for this transaction
      const myIndex = await this.getIndex();
      if (transaction.coordinator !== myIndex) {
        this.logger.debug(
          `Received commitment hash from [${sender}] for tx [${payload.txId}] but this guard is not the coordinator. Coordinator index: ${transaction.coordinator}, my index: ${myIndex}.`,
        );
        return;
      }
      if (transaction.secret === undefined) {
        this.logger.warn(
          `Received commitment hash for tx [${payload.txId}] but this guard has not generated its own commitment for this round.`,
        );
        return;
      }
      // once locked or when enough hashes are recorded, new commitment hashes are not processed
      if (
        transaction.lock !== undefined ||
        Object.keys(transaction.commitmentHashes).length >=
          transaction.requiredSigner
      ) {
        this.logger.debug(
          `Ignored commitment hash from [${sender}] for tx [${payload.txId}]: enough commitment hashes are already received or the signer set is locked.`,
        );
        return;
      }
      if (!pub || transaction.commitmentHashes[pub] !== undefined) {
        this.logger.warn(
          `Ignored commitment hash from [${sender}] for tx [${payload.txId}]: duplicate or unknown sender.`,
        );
        return;
      }

      try {
        transaction.commitmentHashes[pub] = {
          hash: payload.commitmentHash,
          positions: payload.positions,
        };
        const willSignPubs = Object.keys(transaction.commitmentHashes);
        this.logger.info(
          `Received commitment hash from [${index}] for tx [${payload.txId}]. (${willSignPubs.length}/${transaction.requiredSigner})`,
        );
        if (willSignPubs.length < transaction.requiredSigner) return;

        // peers only accept lock in this guard's turn
        if (myIndex !== this.getCurrentTurnInd()) {
          this.logger.debug(
            `Tx [${payload.txId}] has enough commitment hashes but it's not this guard's turn anymore. Skipped locking.`,
          );
          return;
        }
        const myPub = this.getPk();
        const committedInds = willSignPubs.map((pub) =>
          this.ergoGuardPks.indexOf(pub),
        );
        if (committedInds.includes(-1)) {
          throw Error('A committed guard is not in the guard public keys');
        }
        this.logger.info(
          `Tx [${payload.txId}] has enough commitment hashes. Indexes: [${committedInds}]`,
        );
        const simulated = this.ergoGuardPks.filter(
          (pub) => !willSignPubs.includes(pub),
        );

        // simulate the absent guards with random stand-ins for all signers;
        // the real commitments are not revealed yet
        const inputLen = transaction.tx.unsigned_tx().inputs().len();
        const standIns = MultiSigUtils.standInCommitmentsToHintBag(
          willSignPubs.map(
            (pub) => transaction.commitmentHashes[pub].positions,
          ),
          willSignPubs,
          inputLen,
        );
        const signedTxSim =
          MultiSigUtils.getEmptyProver().sign_reduced_transaction_multi(
            transaction.tx,
            standIns,
          );
        const simHints = await this.multiSigUtilsInstance.extract_hints(
          signedTxSim,
          transaction.boxes,
          transaction.dataBoxes,
          [],
          simulated,
        );

        transaction.simulatedBag = simHints;
        transaction.lock = {
          txId: payload.txId,
          committedInds,
          commitmentHashes: willSignPubs.map(
            (pub) => transaction.commitmentHashes[pub].hash,
          ),
          simulated: MultiSigUtils.toReducedPublishedCommitmentsArray(
            simHints,
            simulated,
          ),
          simulatedProofs: MultiSigUtils.toReducedPublishedProofsArray(
            simHints,
            simulated,
          ),
        };
        lockPayload = transaction.lock;

        toSendPeers = (await this.peersWithIds())
          .filter(
            (peer) => willSignPubs.includes(peer.pub) && peer.pub !== myPub,
          )
          .map((peer) => peer.id)
          .filter((id): id is string => id !== undefined);
      } catch (e) {
        // undo the failed lock attempt so another commitment hash can complete the set
        delete transaction.commitmentHashes[pub];
        transaction.lock = undefined;
        lockPayload = undefined;
        this.logger.warn(
          `Failed to lock the signer set for tx [${payload.txId}] after the commitment hash from [${sender}]: ${e}`,
        );
        if (e instanceof Error && e.stack) this.logger.warn(e.stack);
      }
    } finally {
      this.logger.debug(
        `Releasing semaphore after handling commitment hash for tx [${payload.txId}]`,
      );
      release();
    }

    if (!lockPayload) return;
    // the turn may have changed while locking
    if ((await this.getIndex()) !== this.getCurrentTurnInd()) {
      this.logger.debug(
        `Tx [${payload.txId}] is locked but it's not this guard's turn anymore. Skipped sending lock.`,
      );
      return;
    }
    this.logger.info(
      `All commitment hashes received for tx [${payload.txId}]. Locking the signer set...`,
    );
    await this.sendMessage(
      MessageType.Lock,
      lockPayload,
      toSendPeers,
      this.getDate(),
    );
  };

  /**
   * a committed peer accepts the coordinator's lock of the signer set and
   * simulated proofs, then reveals its commitment to the coordinator
   * @param sender the peer who sent the lock
   * @param payload lock payload
   * @param index index of the guard that sent the lock
   */
  handleLock = async (
    sender: string,
    payload: LockPayload,
    index: number,
  ): Promise<void> => {
    const currentTurn = this.getCurrentTurnInd();
    if (currentTurn !== index) {
      this.logger.debug(
        `Received lock from [${sender}] but it's not that guard's turn. The correct turn is [${currentTurn}].`,
      );
      return;
    }
    try {
      const { transaction, release } = await this.getQueuedTransaction(
        payload.txId,
      );
      let revealPayload: RevealPayload | undefined;
      try {
        if (transaction.tx === undefined) {
          this.logger.warn(
            `Received lock for tx [${payload.txId}] but the transaction is not properly in the queue yet.`,
          );
          return;
        }
        const myPub = this.getPk();
        const myCommitment = transaction.commitments[myPub];
        if (
          transaction.secret === undefined ||
          transaction.ownCommitmentHash === undefined ||
          myCommitment === undefined
        ) {
          this.logger.warn(
            `Received lock for tx [${payload.txId}] but this guard has no unused commitment for it (already signed or not committed).`,
          );
          return;
        }
        if (transaction.coordinator !== index) {
          this.logger.warn(
            `Received lock from [${sender}] for tx [${payload.txId}] but that guard is not the coordinator of this tx. Coordinator index: ${transaction.coordinator}, sender index: ${index}.`,
          );
          return;
        }
        // one lock per commitment generation
        if (transaction.lock !== undefined) {
          this.logger.warn(
            `Received lock from [${sender}] for tx [${payload.txId}] but this guard has already accepted a lock for its commitment.`,
          );
          return;
        }
        const peerPubs = this.peers().map((peer) => peer.pub);
        if (
          !this.isValidCommittedSet(
            payload,
            peerPubs.length,
            transaction.requiredSigner,
          )
        ) {
          this.logger.warn(
            `Received lock from [${sender}] for tx [${payload.txId}] with an invalid committed set.`,
          );
          return;
        }
        const myPosition = payload.committedInds.indexOf(
          peerPubs.indexOf(myPub),
        );
        if (
          myPosition === -1 ||
          payload.commitmentHashes[myPosition] !== transaction.ownCommitmentHash
        ) {
          this.logger.warn(
            `Received lock from [${sender}] for tx [${payload.txId}] that does not contain this guard's commitment hash.`,
          );
          return;
        }
        transaction.lock = {
          txId: payload.txId,
          committedInds: payload.committedInds,
          commitmentHashes: payload.commitmentHashes,
          simulated: payload.simulated,
          simulatedProofs: payload.simulatedProofs,
        };
        revealPayload = { txId: payload.txId, commitment: myCommitment };
      } finally {
        this.logger.debug(
          `Releasing semaphore after handling lock for tx [${payload.txId}]`,
        );
        release();
      }

      if (!revealPayload) return;

      this.logger.info(
        `Revealing commitment to [${sender}] for tx [${payload.txId}]...`,
      );
      await this.sendMessage(
        MessageType.Reveal,
        revealPayload,
        [sender],
        this.getDate(),
      );
    } catch (e) {
      this.logger.warn(
        `An unknown exception occurred while handling lock from other peer: ${e}`,
      );
    }
  };

  /**
   * the coordinator collects the commitments revealed by the committed peers,
   * checks each against the locked hash and, when all are revealed, signs
   * its own partial proof and initiates the sign
   * @param sender the peer who revealed its commitment
   * @param payload reveal payload
   * @param index index of the guard that sent the reveal
   */
  handleReveal = async (
    sender: string,
    payload: RevealPayload,
    index: number,
  ): Promise<void> => {
    let initiateSignPayload: InitiateSignPayload | undefined;
    let toSendPeers: string[] = [];
    try {
      const { transaction, release } = await this.getQueuedTransaction(
        payload.txId,
      );
      try {
        if (transaction.tx === undefined) {
          this.logger.debug(
            `Received reveal for tx [${payload.txId}] but the transaction is not properly in the queue yet.`,
          );
          return;
        }
        const myIndex = await this.getIndex();
        if (transaction.coordinator !== myIndex) {
          this.logger.debug(
            `Received reveal from [${sender}] for tx [${payload.txId}] but this guard is not the coordinator. Coordinator index: ${transaction.coordinator}, my index: ${myIndex}.`,
          );
          return;
        }
        // peers only accept initiate sign in this guard's turn
        if (myIndex !== this.getCurrentTurnInd()) {
          this.logger.debug(
            `Received reveal for tx [${payload.txId}] but it's not this guard's turn anymore.`,
          );
          return;
        }
        const lock = transaction.lock;
        const pub = this.ergoGuardPks[index];
        const myPub = this.getPk();
        const lockPosition = lock ? lock.committedInds.indexOf(index) : -1;
        if (
          !lock ||
          transaction.secret === undefined ||
          lockPosition === -1 ||
          !pub ||
          pub === myPub ||
          transaction.commitments[pub] !== undefined
        ) {
          this.logger.warn(
            `Ignored reveal from [${sender}] for tx [${payload.txId}]: not locked, not a committed guard or already revealed.`,
          );
          return;
        }
        // stored together with the lock; missing means a local bug, not a bad reveal
        const simulatedBag = transaction.simulatedBag;
        if (!simulatedBag) {
          this.logger.warn(
            `Ignored reveal from [${sender}] for tx [${payload.txId}]: the locked simulated hints are missing.`,
          );
          return;
        }
        if (
          MultiSigUtils.commitmentHash(payload.commitment) !==
            lock.commitmentHashes[lockPosition] ||
          // the simulation used the positions sent with the hash
          JSON.stringify(
            MultiSigUtils.commitmentPositions(payload.commitment),
          ) !== JSON.stringify(transaction.commitmentHashes[pub]?.positions)
        ) {
          this.logger.warn(
            `Ignored reveal from [${sender}] for tx [${payload.txId}]: the commitment does not match its locked hash or reported positions.`,
          );
          return;
        }
        transaction.commitments[pub] = payload.commitment;
        this.logger.info(
          `Received revealed commitment from [${index}] for tx [${payload.txId}]. (${
            Object.keys(transaction.commitments).length
          }/${lock.committedInds.length})`,
        );
        if (
          Object.keys(transaction.commitments).length <
          lock.committedInds.length
        )
          return;

        const willSignPubs = lock.committedInds.map(
          (ind) => this.ergoGuardPks[ind],
        );
        const cmts = willSignPubs.map((pub) => transaction.commitments[pub]);
        const inputLen = transaction.tx.unsigned_tx().inputs().len();
        const hints = MultiSigUtils.publishedCommitmentsToHintBag(
          cmts,
          willSignPubs,
          inputLen,
        );
        MultiSigUtils.add_hints(hints, simulatedBag, inputLen);

        // a commitment secret must sign only once; consume it before signing
        const secret = transaction.secret;
        transaction.secret = undefined;
        MultiSigUtils.add_hints(hints, secret, inputLen);
        const signedTx = this.getProver().sign_reduced_transaction_multi(
          transaction.tx,
          hints,
        );
        const myHint = await this.multiSigUtilsInstance.extract_hints(
          signedTx,
          transaction.boxes,
          transaction.dataBoxes,
          [myPub],
          [],
        );
        transaction.signs[myPub] = MultiSigUtils.hintBagToPublishedProof(
          myHint,
          myPub,
        );

        initiateSignPayload = { txId: payload.txId, cmts };
        toSendPeers = (await this.peersWithIds())
          .filter(
            (peer) => willSignPubs.includes(peer.pub) && peer.pub !== myPub,
          )
          .map((peer) => peer.id)
          .filter((id): id is string => id !== undefined);
      } finally {
        this.logger.debug(
          `Releasing semaphore after handling reveal for tx [${payload.txId}]`,
        );
        release();
      }

      if (!initiateSignPayload) return;
      // the turn may have changed while signing
      if ((await this.getIndex()) !== this.getCurrentTurnInd()) {
        this.logger.debug(
          `Tx [${payload.txId}] is ready to sign but it's not this guard's turn anymore. Skipped initiating sign.`,
        );
        return;
      }
      this.logger.info(
        `All commitments revealed for tx [${payload.txId}]. Initiating sign...`,
      );
      await this.sendMessage(
        MessageType.InitiateSign,
        initiateSignPayload,
        toSendPeers,
        this.getDate(),
      );
    } catch (e) {
      this.logger.warn(
        `Failed to handle the reveal from [${sender}] for tx [${payload.txId}]: ${e}`,
      );
      if (e instanceof Error && e.stack) this.logger.warn(e.stack);
    }
  };

  /**
   * all committed peers partially sign the transaction and send the proof to the peer with the correct turn.
   * The commitments are checked against the locked hashes;
   * the signer set and simulated proofs are taken from the lock stored earlier
   * @param sender the peer who initiated the sign
   * @param payload initiate sign payload
   * @param index index of the guard that sent the initiate sign
   */
  initiateSign = async (
    sender: string,
    payload: InitiateSignPayload,
    index: number,
  ): Promise<void> => {
    const currentTurn = this.getCurrentTurnInd();
    if (currentTurn !== index) {
      this.logger.debug(
        `Received initiate sign from [${sender}] but it's not that guard's turn. The correct turn is [${currentTurn}].`,
      );
      return;
    }
    try {
      const { transaction, release } = await this.getQueuedTransaction(
        payload.txId,
      );
      let outgoingSignPayload: SignPayload | undefined;
      try {
        if (transaction.tx === undefined) {
          this.logger.warn(
            `Received initiate sign for tx [${payload.txId}] but the transaction is not properly in the queue yet.`,
          );
          return;
        }
        if (transaction.secret === undefined) {
          this.logger.warn(
            `Received initiate sign for tx [${payload.txId}] but this guard has no unused commitment for it (already signed or not committed).`,
          );
          return;
        }
        // the commitment secret may only be spent on the round this guard committed to
        if (transaction.coordinator !== index) {
          this.logger.warn(
            `Received initiate sign from [${sender}] for tx [${payload.txId}] but that guard is not the coordinator of this tx. Coordinator index: ${transaction.coordinator}, sender index: ${index}.`,
          );
          return;
        }
        const lock = transaction.lock;
        if (lock === undefined) {
          this.logger.warn(
            `Received initiate sign from [${sender}] for tx [${payload.txId}] but this guard has not accepted a lock for its commitment.`,
          );
          return;
        }
        const myPub = this.getPk();
        const peerPubs = this.peers().map((peer) => peer.pub);
        if (
          !Array.isArray(payload.cmts) ||
          payload.cmts.length !== lock.committedInds.length
        ) {
          this.logger.warn(
            `Received initiate sign from [${sender}] for tx [${payload.txId}] with commitments that do not match the lock.`,
          );
          return;
        }
        // every commitment must be the one locked for its guard
        if (
          !payload.cmts.every(
            (cmt, k) =>
              MultiSigUtils.commitmentHash(cmt) === lock.commitmentHashes[k],
          )
        ) {
          this.logger.warn(
            `Received initiate sign from [${sender}] for tx [${payload.txId}] with commitments that differ from the locked ones.`,
          );
          return;
        }
        this.logger.info(`Initiating sign for tx [${payload.txId}]...`);
        const committed = lock.committedInds.map((ind) => peerPubs[ind]);
        const simulated = this.peers()
          .filter((peer) => !committed.includes(peer.pub))
          .map((peer) => peer.pub);

        const inputLen = transaction.tx.unsigned_tx().inputs().len();
        const hints = wasm.TransactionHintsBag.empty();
        const cmtHints = MultiSigUtils.publishedCommitmentsToHintBag(
          payload.cmts,
          committed,
          inputLen,
        );
        MultiSigUtils.add_hints(hints, cmtHints, inputLen);

        const simHints = MultiSigUtils.publishedCommitmentsToHintBag(
          lock.simulated,
          simulated,
          inputLen,
          'cmtSimulated',
        );
        MultiSigUtils.add_hints(hints, simHints, inputLen);

        const simProofs = MultiSigUtils.publishedProofsToHintBag(
          lock.simulatedProofs,
          simulated,
          inputLen,
          'proofSimulated',
        );
        MultiSigUtils.add_hints(hints, simProofs, inputLen);

        // a commitment secret must sign only once; consume it before signing
        const secret = transaction.secret;
        transaction.secret = undefined;
        MultiSigUtils.add_hints(hints, secret, inputLen);

        const partial = this.getProver().sign_reduced_transaction_multi(
          transaction.tx,
          hints,
        );
        const signer = [myPub];
        const myHints = await this.multiSigUtilsInstance.extract_hints(
          partial,
          transaction.boxes,
          transaction.dataBoxes,
          signer,
          [],
        );
        const proof = MultiSigUtils.hintBagToPublishedProof(myHints, myPub);

        outgoingSignPayload = {
          proof: proof,
          txId: payload.txId,
        };
      } finally {
        this.logger.debug(
          `Releasing semaphore after preparing initiate sign response for tx [${payload.txId}]`,
        );
        release();
      }

      if (!outgoingSignPayload) return;

      this.logger.info(
        `Sending proof to [${sender}] for tx [${payload.txId}]...`,
      );
      await this.sendMessage(
        MessageType.Sign,
        outgoingSignPayload,
        [sender],
        this.getDate(),
      );
    } catch (e) {
      this.logger.warn(
        `An unknown exception occurred while handling initiate sign from other peer: ${e}`,
      );
    }
  };

  /**
   * the peer with the correct turn collects partial proofs and signs the transaction when all proofs are collected
   * will send the signed transaction to all peers
   * @param sender sender of the proof
   * @param payload proof payload
   * @param index index of the guard that sent the proof
   */
  handleSign = async (
    sender: string,
    payload: SignPayload,
    index: number,
  ): Promise<void> => {
    let signedTxBytes: string | undefined;
    let broadcastPayload: SignedTxPayload | undefined;
    let recipients: string[] = [];
    try {
      const { transaction, release } = await this.getQueuedTransaction(
        payload.txId,
      );
      try {
        if (
          transaction.tx === undefined ||
          transaction.simulatedBag === undefined
        ) {
          this.logger.info(
            `Received proof from [${sender}] for tx [${payload.txId}] but the transaction is not properly in the queue yet.`,
          );
          return;
        }
        const pub = this.ergoGuardPks[index];

        transaction.signs[pub] = payload.proof;
        this.logger.info(
          `Received proof from [${index}] for tx [${payload.txId}]. (${
            Object.keys(transaction.signs).length
          }/${transaction.requiredSigner})`,
        );

        if (
          Object.keys(transaction.signs).length >= transaction.requiredSigner
        ) {
          const signedIndexes = Object.keys(transaction.signs).map((pub) =>
            this.ergoGuardPks.indexOf(pub),
          );
          this.logger.info(
            `Tx [${payload.txId}] has enough proofs. Indexes: [${signedIndexes.join(
              ', ',
            )}]`,
          );

          const inputLen = transaction.tx.unsigned_tx().inputs().len();
          const allHints = wasm.TransactionHintsBag.empty();
          const signedOrder = Object.keys(transaction.signs);
          const signedProofs = signedOrder.map((key) => transaction.signs[key]);
          const hintBag = MultiSigUtils.publishedProofsToHintBag(
            signedProofs,
            signedOrder,
            inputLen,
          );
          MultiSigUtils.add_hints(allHints, hintBag, inputLen);

          MultiSigUtils.add_hints(allHints, transaction.simulatedBag, inputLen);

          const cmtHints = MultiSigUtils.publishedCommitmentsToHintBag(
            Object.values(transaction.commitments),
            Object.keys(transaction.commitments),
            inputLen,
          );
          MultiSigUtils.add_hints(allHints, cmtHints, inputLen);

          const signed =
            MultiSigUtils.getEmptyProver().sign_reduced_transaction_multi(
              transaction.tx,
              allHints,
            );
          signedTxBytes = Buffer.from(signed.sigma_serialize_bytes()).toString(
            'base64',
          );

          broadcastPayload = {
            txBytes: signedTxBytes,
          };
          const myPub = this.getPk();
          recipients = (await this.peersWithIds())
            .filter((peer) => peer.pub !== myPub)
            .map((peer) => peer.id)
            .filter((id): id is string => id !== undefined);
        }
      } finally {
        this.logger.debug(
          `Releasing semaphore after processing proof from [${sender}] for tx [${payload.txId}]`,
        );
        release();
      }
    } catch (e) {
      this.logger.warn(
        `An unknown exception occurred while handling initiate sign from other peer: ${e}`,
      );
      return;
    }

    if (!signedTxBytes || !broadcastPayload) return;

    await this.handleSignedTx(signedTxBytes);

    await this.sendMessage(
      MessageType.SignedTx,
      broadcastPayload,
      recipients,
      this.getDate(),
    );
  };

  /**
   * handles fully signed transaction
   * checks if the transaction is valid and resolve the promise
   * @param txBytes base64 encoded signed transaction
   */
  handleSignedTx = async (txBytes: string): Promise<void> => {
    try {
      const tx = wasm.Transaction.sigma_parse_bytes(
        Uint8Array.from(Buffer.from(txBytes, 'base64')),
      );
      const txId = tx.id().to_str();
      const { transaction, release } = await this.getQueuedTransaction(txId);
      try {
        const isTxValid = await this.multiSigUtilsInstance.verifyInput(
          tx,
          transaction.boxes,
          transaction.dataBoxes,
        );
        this.logger.info(
          `Received signed tx [${txId}] and it is ${isTxValid ? 'valid' : 'invalid'}`,
        );

        if (isTxValid && transaction.resolve) transaction.resolve(tx);
        if (!isTxValid && transaction.reject)
          transaction.reject(`Signed transaction ${txId} is invalid`);

        this.transactions.delete(txId);
      } finally {
        this.logger.debug(
          `Releasing semaphore after validating signed tx [${txId}]`,
        );
        release();
      }
    } catch (e) {
      this.logger.warn(
        `An unknown exception occurred while handling signed transaction: ${e}`,
      );
    }
  };

  /**
   * if it's this peer's turn, generate commitment for the transaction
   * asks other peers to generate commitment
   * @param txId
   */
  public handleMyTurnForTx = async (txId: string) => {
    const transaction = this.transactions.get(txId);
    if (!transaction) return;

    const myInd = await this.getIndex();

    if ((await this.isMyTurn()) && transaction.coordinator !== myInd) {
      this.logger.debug(
        `Initiating sign for tx [${txId}] because it's this guards turn. The correct turn is [${await this.getCurrentTurnId()}]...`,
      );
      // becoming the coordinator cleans the tx state under the semaphore
      if (!(await this.generateCommitment(txId))) return;
      //   ask peers to generate commitment
      const myPub = this.getPk();
      await this.sendMessage(
        MessageType.GenerateCommitment,
        {
          txId: txId,
        },
        await this.peersWithIds().then((peers) =>
          peers
            .filter((peer) => peer.pub !== myPub)
            .map((peer) => peer.id)
            .filter((id): id is string => id !== undefined),
        ),
        this.getDate(),
      );
    }
  };

  /**
   * if it's this peer's turn, handle all transactions in the queue for potential signing
   */
  public handleMyTurn = async () => {
    if (!(await this.canStartRound(true))) return;
    this.logger.debug(
      `Handling my turn for all transactions in the queue. Current turn: ${await this.getCurrentTurnId()}...`,
    );
    for (const txId of this.transactions.keys()) {
      try {
        await this.handleMyTurnForTx(txId);
      } catch (e) {
        this.logger.error(
          `An unknown exception occurred while handling my turn for tx [${txId}]: ${e}`,
        );
        if (e instanceof Error && e.stack) this.logger.error(e.stack);
      }
    }
  };

  /**
   * cleaning unsigned transaction after txSignTimeout if the transaction still exist in queue
   */
  public cleanup = (): void => {
    this.logger.info('Cleaning MultiSig queue');
    let cleanedTransactionCount = 0;
    this.semaphore.acquire().then(async (release) => {
      try {
        const myIndex = await this.getIndex();
        for (const [key, transaction] of Array.from(this.transactions)) {
          const isCoordinatorUnset = transaction.coordinator === -1;
          const isCoordinatorMine = transaction.coordinator === myIndex;
          if (!isCoordinatorUnset && !isCoordinatorMine) continue;
          if (
            transaction.createTime <
            new Date().getTime() - this.txSignTimeout * 1000
          ) {
            // milliseconds
            if (transaction.tx) {
              this.logger.debug(
                `Tx [${transaction.tx.unsigned_tx().id().to_str()}] got timeout in MultiSig signing process`,
              );
            }
            if (transaction.reject) {
              transaction.reject('Timed out');
            }
            this.transactions.delete(key);
            cleanedTransactionCount++;
          }
        }
      } catch (e) {
        this.logger.error(
          `An error occurred while removing unsigned transactions from MultiSig queue: ${e}`,
        );
        throw e;
      } finally {
        this.logger.debug('Releasing semaphore after cleanup execution');
        release();
      }
      this.logger.info(`MultiSig queue cleaned up`, {
        count: cleanedTransactionCount,
      });
    });
  };

  /**
   * Process new message from other guards.
   * @param type message type
   * @param payload message payload
   * @param signature message signature
   * @param index sender's index
   * @param peerId the sender's peer id
   * @param timestamp message timestamp
   */
  public processMessage = async (
    type: string,
    payload: unknown,
    signature: string,
    index: number,
    peerId: string,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    timestamp: number,
  ): Promise<void> => {
    this.peersMustBeInitialized();
    switch (type) {
      case MessageType.GenerateCommitment: {
        await this.generateCommitment(
          (payload as GenerateCommitmentPayload).txId,
          index, // Pass the coordinator's index
        );
        break;
      }
      case MessageType.CommitmentHash:
        await this.handleCommitmentHash(
          peerId,
          payload as CommitmentHashPayload,
          index,
        );
        break;
      case MessageType.Lock:
        await this.handleLock(peerId, payload as LockPayload, index);
        break;
      case MessageType.Reveal:
        await this.handleReveal(peerId, payload as RevealPayload, index);
        break;
      case MessageType.InitiateSign:
        await this.initiateSign(peerId, payload as InitiateSignPayload, index);
        break;
      case MessageType.Sign:
        await this.handleSign(peerId, payload as SignPayload, index);
        break;
      case MessageType.SignedTx: {
        await this.handleSignedTx((payload as SignedTxPayload).txBytes);
        break;
      }
    }
  };

  /**
   * Allows setting (or updating) the Ergo blockchain public keys
   */
  public handlePublicKeysChange = (ergoPks: Array<string>): void => {
    this.ergoGuardPks = [...ergoPks];
  };
}
