import { randomBytes } from 'crypto';
import * as wasm from 'ergo-lib-wasm-nodejs';
import { vi } from 'vitest';

import { GuardDetection } from '@rosen-bridge/detection';
import { ECDSA } from '@rosen-bridge/encryption';

import {
  CommitmentHashPayload,
  ErgoMultiSigConfig,
  LockPayload,
  MultiSigHandler,
  MultiSigUtils,
  PublishedCommitment,
  PublishedProof,
} from '../../lib';
import { mockedErgoStateContext, testPubs, testSecrets } from '../testData';
import TestConfigs from './testConfigs';

class TestUtils {
  /**
   * generates 32 bytes random data used for the identifiers such as txId
   */
  static generateRandomId = (): string => randomBytes(32).toString('hex');

  /**
   * generates a MultiSigHandler instance
   * @param secret secret of the handler
   * @param submit submit function for messages
   * @param pks public keys of the handlers
   * @param config config fields to override
   */
  static generateMultiSigHandlerInstance = async (
    secret: string,
    submit: (msg: string, peers: Array<string>) => unknown,
    pks?: string[],
    config?: Partial<ErgoMultiSigConfig>,
  ): Promise<MultiSigHandler> => {
    const multiSigUtilsInstance = new MultiSigUtils(async () => {
      return mockedErgoStateContext;
    });
    const pubKeys = pks ? pks : testPubs;
    const commPks = [...pubKeys].reverse();
    const commSecrets = [...testSecrets].reverse();
    const secretInd = testSecrets.indexOf(secret);
    const ecdsaMessageEnc = new ECDSA(commSecrets[secretInd]);
    const guardDetection = new GuardDetection({
      guardsPublicKey: commPks,
      messageEnc: ecdsaMessageEnc,
      submit: submit,
      getPeerId: () => Promise.resolve(commPks[secretInd]),
    });
    guardDetection.activeGuards = async () => {
      return commPks.map((pk, index) => {
        return { peerId: pk, publicKey: pk, index: index };
      });
    };

    const handler = new MultiSigHandler({
      multiSigUtilsInstance: multiSigUtilsInstance,
      messageEnc: ecdsaMessageEnc,
      secretHex: secret,
      txSignTimeout: TestConfigs.txSignTimeout,
      submit: submit,
      guardDetection: guardDetection,
      commGuardsPk: commPks,
      ...config,
    });

    handler.handlePublicKeysChange(pubKeys);
    return handler;
  };

  /**
   * add a transaction to the queue without initiating sign
   * @param handler multi-sig handler
   * @param tx reduced transaction for multi-sig transaction
   * @param requiredSign number of required signatures
   * @param boxes input boxes for transaction
   * @param dataBoxes data input boxes for transaction
   */
  static addTx = async (
    handler: MultiSigHandler,
    tx: wasm.ReducedTransaction,
    requiredSign: number,
    boxes: Array<wasm.ErgoBox>,
    dataBoxes: Array<wasm.ErgoBox>,
  ) => {
    return handler
      .getQueuedTransaction(tx.unsigned_tx().id().to_str())
      .then(({ transaction, release }) => {
        transaction.tx = tx;
        transaction.boxes = boxes;
        transaction.requiredSigner = requiredSign;
        transaction.dataBoxes = dataBoxes;
        release();
      });
  };

  /**
   * generates a random valid curve point, hex encoded
   */
  static generateRandomPoint = (): string =>
    Buffer.from(
      wasm.SecretKey.random_dlog().get_address().content_bytes(),
    ).toString('hex');

  /**
   * position of a guard in the sigma tree of the test guard box: its rank among
   * the sorted public keys
   * @param pub public key of the guard
   */
  static positionOf = (pub: string): string =>
    `0-${[...testPubs].sort().indexOf(pub)}`;

  /**
   * generates a commitment of a guard with random points, as a peer would
   * reveal it
   * @param pub public key of the guard
   * @param inputLen input length of the transaction
   */
  static generatePeerCommitment = (
    pub: string,
    inputLen = 1,
  ): PublishedCommitment => {
    const commitment: PublishedCommitment = {};
    for (let input = 0; input < inputLen; input++) {
      commitment[`${input}`] = [
        {
          a: TestUtils.generateRandomPoint(),
          position: TestUtils.positionOf(pub),
        },
      ];
    }
    return commitment;
  };

  /**
   * generates the payload of the commitment message for a commitment
   * @param txId transaction id
   * @param commitment commitment to send its hash and positions
   */
  static generateCommitmentHashPayload = (
    txId: string,
    commitment: PublishedCommitment,
  ): CommitmentHashPayload => ({
    txId,
    commitmentHash: MultiSigUtils.commitmentHash(commitment),
    positions: MultiSigUtils.commitmentPositions(commitment),
  });

  /**
   * generates a lock payload for the committed guards. The simulated data of
   * the other guards is random
   * @param txId transaction id
   * @param committedInds indexes of the committed guards
   * @param commitments commitments of the committed guards, with the same order
   * @param inputLen input length of the transaction
   */
  static generateLockPayload = (
    txId: string,
    committedInds: number[],
    commitments: PublishedCommitment[],
    inputLen = 1,
  ): LockPayload => {
    const simulatedPubs = testPubs.filter(
      (pub, ind) => !committedInds.includes(ind),
    );
    return {
      txId,
      committedInds,
      commitmentHashes: commitments.map(MultiSigUtils.commitmentHash),
      simulated: simulatedPubs.map((pub) =>
        TestUtils.generatePeerCommitment(pub, inputLen),
      ),
      simulatedProofs: simulatedPubs.map((pub) => {
        const proof: PublishedProof = {};
        for (let input = 0; input < inputLen; input++) {
          proof[`${input}`] = [
            {
              proof: randomBytes(56).toString('hex'),
              position: TestUtils.positionOf(pub),
            },
          ];
        }
        return proof;
      }),
    };
  };

  /**
   * mocks the signing of a handler: its native signer, the empty prover and
   * the hint extraction. Returns the spy of the native signer
   * @param handler multi-sig handler
   */
  static mockNativeSigning = (handler: MultiSigHandler) => {
    const nativeSign = vi
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .spyOn((handler as any).getProver(), 'sign_reduced_transaction_multi')
      .mockReturnValue({} as wasm.Transaction);
    vi.spyOn(MultiSigUtils, 'getEmptyProver').mockReturnValue({
      sign_reduced_transaction_multi: () => ({}) as wasm.Transaction,
    } as unknown as wasm.Wallet);
    vi.spyOn(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (handler as any).multiSigUtilsInstance,
      'extract_hints',
    ).mockResolvedValue(wasm.TransactionHintsBag.empty());
    return nativeSign;
  };

  /**
   * a peer generates its commitment for the coordinator, then accepts a lock of
   * the coordinator and itself. Returns the lock and the commitments
   * @param handler multi-sig handler of the peer
   * @param txId transaction id
   * @param coordinatorInd index of the coordinator
   */
  static commitAndLock = async (
    handler: MultiSigHandler,
    txId: string,
    coordinatorInd = 0,
  ) => {
    await handler.generateCommitment(txId, coordinatorInd);
    const { transaction, release } = await handler.getQueuedTransaction(txId);
    release();
    const myCommitment = transaction.commitments[handler.getPk()];
    const coordinatorCommitment = TestUtils.generatePeerCommitment(
      testPubs[coordinatorInd],
    );
    const lock = TestUtils.generateLockPayload(
      txId,
      [coordinatorInd, testPubs.indexOf(handler.getPk())],
      [coordinatorCommitment, myCommitment],
    );
    await handler.handleLock(`${coordinatorInd}`, lock, coordinatorInd);
    return { lock, myCommitment, coordinatorCommitment, transaction };
  };
}

export default TestUtils;
