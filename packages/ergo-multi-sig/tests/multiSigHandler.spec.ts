import {
  ErgoBox,
  ReducedTransaction,
  Transaction,
  TransactionHintsBag,
  Wallet,
} from 'ergo-lib-wasm-nodejs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  CommitmentJson,
  GenerateCommitmentPayload,
  LockPayload,
  MessageType,
  MultiSigUtils,
  PublishedCommitment,
} from '../lib';
import {
  turnStartDelay as defaultTurnStartDelay,
  turnTime as defaultTurnTime,
} from '../lib/const';
import { boxJs, testCmt, testPubs, testSecrets } from './testData';
import { SenderSimulated } from './testUtils/senderSimulated';
import TestUtils from './testUtils/testUtils';
import {
  getChangeBoxJs,
  getOutBoxJs,
  jsToReducedTx,
} from './testUtils/txUtils';

const fee = 1000000;
const tree =
  '0008cd03e5bedab3f782ef17a73e9bdc41ee0e18c3ab477400f35bcf7caa54171db7ff36';
const out = getOutBoxJs(tree, ['ERG', 10000000]);
const ins = [boxJs];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const dataBoxes: any = [];
const change = getChangeBoxJs(ins, [out], tree, fee);
const reduced = jsToReducedTx(ins, [out, change], dataBoxes, 1311604, fee);
const requiredSings = 6;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const boxes = ins.map((i: any) => ErgoBox.from_json(JSON.stringify(i)));
const turnTime = defaultTurnTime * 1000;
const turnStartDelay = defaultTurnStartDelay * 1000;
const txId = reduced.unsigned_tx().id().to_str();
const otherCommitment = testCmt.payload.commitment as PublishedCommitment;
const otherCommitmentHashPayload = TestUtils.generateCommitmentHashPayload(
  txId,
  otherCommitment,
);

describe('MultiSigHandler', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('peers', () => {
    /**
     * @target MultiSigHandler.peers should return pks without IDs
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance
     * - Call peers
     * @expected
     * - returned value should be pks without IDs
     * - returned value length should be equal to the testPubs length
     * - returned value should not have IDs
     */
    it('should return pks without IDs', async () => {
      const sender = vi.fn();
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        sender,
        testPubs,
      );
      handler.peers().forEach((peer) => {
        expect(peer.id).toBeUndefined();
      });
      expect(handler.peers().length).toEqual(testPubs.length);
    });
  });

  describe('peersWithIds', () => {
    /**
     * @target MultiSigHandler.peersWithIds should return pks with IDs
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance
     * - Call peersWithIds
     * @expected
     * - returned value should be pks with IDs
     * - returned value length should be equal to the testPubs length
     */
    it('should return pks with IDs', async () => {
      const sender = vi.fn();
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        sender,
        testPubs,
      );
      (await handler.peersWithIds()).forEach((peer) => {
        expect(peer.id).toBeDefined();
      });
      expect(handler.peers().length).toEqual(testPubs.length);
    });
  });

  describe('getCurrentTurnId', () => {
    /**
     * @target MultiSigHandler.getCurrentTurnId should return ID for the guard with the current turn
     * @dependencies
     * @scenario
     * - mock `setSystemTime`
     * - run test
     * - check returned value
     * @expected
     * - returned value should be ID for the guard with the current turn
     */
    it('should return ID for the guard with the current turn', async () => {
      const sender = vi.fn();
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        sender,
        testPubs,
      );
      vi.setSystemTime(0);
      const turnInd = handler.getCurrentTurnInd();
      const ids = [...testPubs].reverse();
      const id = await handler.getCurrentTurnId();
      expect(id).toEqual(ids[turnInd]);
      vi.setSystemTime(turnTime);
      const turnInd2 = handler.getCurrentTurnInd();
      const id2 = await handler.getCurrentTurnId();
      expect(id2).toEqual(ids[turnInd2]);
    });
  });

  describe('getCurrentTurnInd', () => {
    /**
     * @target MultiSigHandler.getCurrentTurnInd should return current turn index
     * @dependencies
     * @scenario
     * - mock `setSystemTime`
     * - run test
     * - check returned value
     * @expected
     * - returned value should be current turn index
     */
    it('should return current turn index', async () => {
      const sender = vi.fn();
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        sender,
        testPubs,
      );
      vi.setSystemTime(0);
      expect(handler.getCurrentTurnInd()).to.equal(0);
      vi.setSystemTime(turnTime);
      expect(handler.getCurrentTurnInd()).to.equal(1);
      vi.setSystemTime(turnTime * testPubs.length + 1);
      expect(handler.getCurrentTurnInd()).to.equal(0);
    });
  });

  /**
   * @target MultiSigHandler.isMyTurn should return true if it is my turn
   * @dependencies
   * @scenario
   * - mock `setSystemTime`
   * - run test
   * - check returned value
   * @expected
   * - returned value should be true for the first handler
   * - returned value should be false for the second handler
   */
  describe('isMyTurn', () => {
    it('should return true if it is my turn', async () => {
      const sender = vi.fn();
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        sender,
        testPubs,
      );
      const handler2 = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[1],
        sender,
        testPubs,
      );
      vi.setSystemTime(0);
      expect(await handler.isMyTurn()).toEqual(true);
      vi.setSystemTime(turnTime);
      expect(await handler.isMyTurn()).toEqual(false);
      expect(await handler2.isMyTurn()).toEqual(true);
    });
  });

  describe('getQueuedTransaction', () => {
    /**
     * @target MultiSigHandler.getQueuedTransaction should return queued transaction
     * @dependencies
     * @scenario
     * - mock `queuedTransaction`
     * - run test
     * @expected
     * - returned value should be same as `queuedTransaction`
     */
    it('should return an empty transaction for new txId', async () => {
      // mock `queuedTransaction`
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      const txId = 'test';
      const { transaction } = await handler.getQueuedTransaction(txId);
      expect(transaction.coordinator).toEqual(-1);
    });

    /**
     * @target MultiSigHandler.getQueuedTransaction should return an empty transaction for new txId
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance
     * - Call getQueuedTransaction with a test transaction ID
     * @expected
     * - The returned transaction should have a coordinator property equal to -1
     */
    it('should return the queued transaction', async () => {
      // mock `queuedTransaction`
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      const txId = 'test';
      const { transaction, release } = await handler.getQueuedTransaction(txId);
      transaction.coordinator = 1;
      release();
      const { transaction: transaction2 } =
        await handler.getQueuedTransaction(txId);
      expect(transaction2.coordinator).toEqual(1);
    });
  });

  describe('signTransaction', () => {
    /**
     * @target MultiSigHandler.signTransaction should put transaction into queue
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance
     * - Call sign with a test transaction, required signs, boxes, and dataBoxes
     * - Call getQueuedTransaction with the transaction ID
     * @expected
     * - The returned transaction should have boxes length equal to 1 and requiredSigner equal to 6
     */
    it('should put transaction into queue', async () => {
      // mock `sign`
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      const mockedGenerateCmt = vi.fn();
      vi.spyOn(handler, 'generateCommitment').mockImplementation(
        mockedGenerateCmt,
      );

      // run test
      handler.sign(reduced, requiredSings, boxes, dataBoxes);
      const { transaction } = await handler.getQueuedTransaction(
        reduced.unsigned_tx().id().to_str(),
      );
      expect(transaction.boxes.length).toEqual(1);
      expect(transaction.requiredSigner).toEqual(6);
    });

    /**
     * @target MultiSigHandler.signTransaction should call generateCommitment
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance
     * - Call sign with a test transaction, required signs, boxes, and dataBoxes
     * @expected
     * - generateCommitment should have been called
     */
    it('should call generateCommitment', async () => {
      // mock `sign`
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      const mockedGenerateCmt = vi.fn();
      vi.spyOn(handler, 'generateCommitment').mockImplementation(
        mockedGenerateCmt,
      );
      expect(mockedGenerateCmt).not.toHaveBeenCalled();
    });
  });

  describe('addTx', () => {
    /**
     * @target MultiSigHandler.addTx should add transaction to the queue
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance
     * - Call addTx with a test transaction, required signs, boxes, and dataBoxes
     * - Call getQueuedTransaction with the transaction ID
     * @expected
     * - The returned transaction should have boxes length equal to 1 and requiredSigner equal to 6
     */
    it('should add transaction to the queue', async () => {
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      await TestUtils.addTx(handler, reduced, requiredSings, boxes, dataBoxes);
      const { transaction } = await handler.getQueuedTransaction(txId);
      expect(transaction.boxes.length).toEqual(1);
      expect(transaction.requiredSigner).toEqual(6);
    });
  });

  describe('generateCommitment', () => {
    /**
     * @target MultiSigHandler.generateCommitment should generate commitment
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance
     * - Call addTx with a test transaction, required signs, boxes, and dataBoxes
     * - Set system time to 0
     * - Call generateCommitment with the transaction ID
     * @expected
     * - The returned transaction should have commitments length equal to 1
     */
    it('should generate commitment', async () => {
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      await TestUtils.addTx(handler, reduced, requiredSings, boxes, dataBoxes);
      vi.setSystemTime(0);
      await handler.generateCommitment(reduced.unsigned_tx().id().to_str());
      const { transaction } = await handler.getQueuedTransaction(
        reduced.unsigned_tx().id().to_str(),
      );
      expect(Object.values(transaction.commitments).length).toEqual(1);
      expect(Object.keys(transaction.commitments)[0]).toEqual(testPubs[0]);
      expect(transaction.secret).toBeDefined();
    });

    /**
     * @target MultiSigHandler.generateCommitment should not call sendMessage if his turn
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance
     * - Call addTx with a test transaction, required signs, boxes, and dataBoxes
     * - Set system time to 0
     * - Call generateCommitment with the transaction ID
     * @expected
     * - sendMessage should not have been called
     */
    it('should not call sendMessage if his turn', async () => {
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      const mockedSendMessage = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(
        mockedSendMessage,
      );
      await TestUtils.addTx(handler, reduced, requiredSings, boxes, dataBoxes);
      vi.setSystemTime(0);
      await handler.generateCommitment(reduced.unsigned_tx().id().to_str());
      expect(mockedSendMessage).not.toHaveBeenCalled();
    });

    /**
     * @target MultiSigHandler.generateCommitment should call sendMessage if not his turn
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance
     * - Call addTx with a test transaction, required signs, boxes, and dataBoxes
     * - Set system time to turnTime
     * - Call generateCommitment with the transaction ID
     * @expected
     * - sendMessage should have been called
     */
    it('should call sendMessage if not his turn', async () => {
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      const mockedSendMessage = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(
        mockedSendMessage,
      );
      await TestUtils.addTx(handler, reduced, requiredSings, boxes, dataBoxes);
      vi.setSystemTime(turnTime);
      await handler.generateCommitment(reduced.unsigned_tx().id().to_str(), 1);
      expect(mockedSendMessage).toHaveBeenCalled();
    });

    /**
     * @target MultiSigHandler.generateCommitment should send only the hash and
     * positions of the commitment to the coordinator
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance and mock sendMessage
     * - Call addTx with a test transaction, required signs, boxes, and dataBoxes
     * - Set system time to 0
     * - Call generateCommitment for coordinator 0
     * @expected
     * - sendMessage should have been called with Commitment holding exactly the
     *   tx id, the hash of the stored commitment and its positions
     */
    it('should send only the hash and positions of the commitment to the coordinator', async () => {
      // - Generate a MultiSigHandler instance and mock sendMessage
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[1],
        vi.fn(),
        testPubs,
      );
      const mockedSendMessage = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(
        mockedSendMessage,
      );
      // - Call addTx with a test transaction, required signs, boxes, and
      //   dataBoxes
      await TestUtils.addTx(handler, reduced, requiredSings, boxes, dataBoxes);

      // - Set system time to 0
      vi.setSystemTime(0);
      // - Call generateCommitment for coordinator 0
      await handler.generateCommitment(txId, 0);

      const { transaction, release } = await handler.getQueuedTransaction(txId);
      release();
      const commitment = transaction.commitments[testPubs[1]];
      expect(mockedSendMessage).toHaveBeenCalledWith(
        MessageType.CommitmentHash,
        {
          txId,
          commitmentHash: MultiSigUtils.commitmentHash(commitment),
          positions: MultiSigUtils.commitmentPositions(commitment),
        },
        expect.anything(),
        expect.anything(),
      );
    });

    /**
     * @target MultiSigHandler.generateCommitment should clear the previous
     * commitment when generating a new one fails
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance
     * - Call addTx with a test transaction, required signs, boxes, and dataBoxes
     * - Set system time to 0
     * - Call generateCommitment for coordinator 0
     * - Mock commitment generation to fail once
     * - Set system time to the turn of guard 2
     * - Call generateCommitment for coordinator 2
     * @expected
     * - generateCommitment should throw
     * - The tx should have no commitment secret
     */
    it('should clear the previous commitment when generating a new one fails', async () => {
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[1],
        vi.fn(),
        testPubs,
      );
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(vi.fn());
      await TestUtils.addTx(handler, reduced, requiredSings, boxes, dataBoxes);

      vi.setSystemTime(0);
      await handler.generateCommitment(txId, 0);
      vi.spyOn(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (handler as any).getProver(),
        'generate_commitments_for_reduced_transaction',
      ).mockImplementationOnce(() => {
        throw new Error('generation failed');
      });
      vi.setSystemTime(2 * turnTime);
      await expect(handler.generateCommitment(txId, 2)).rejects.toThrow(
        'generation failed',
      );

      const { transaction, release } = await handler.getQueuedTransaction(txId);
      release();
      expect(transaction.secret).toBeUndefined();
    });

    /**
     * @target MultiSigHandler.generateCommitment should reset the coordinator
     * when generating a new commitment fails
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance
     * - Call addTx with a test transaction, required signs, boxes, and dataBoxes
     * - Set system time to the turn of guard 0
     * - Call generateCommitment as the coordinator
     * - Mock commitment generation to fail once
     * - Set system time to the turn of guard 2
     * - Call generateCommitment for coordinator 2
     * @expected
     * - generateCommitment should throw
     * - The tx should have no coordinator
     */
    it('should reset the coordinator when generating a new commitment fails', async () => {
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(vi.fn());
      await TestUtils.addTx(handler, reduced, requiredSings, boxes, dataBoxes);

      vi.setSystemTime(0);
      await handler.generateCommitment(txId);
      vi.spyOn(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (handler as any).getProver(),
        'generate_commitments_for_reduced_transaction',
      ).mockImplementationOnce(() => {
        throw new Error('generation failed');
      });
      vi.setSystemTime(2 * turnTime);
      await expect(handler.generateCommitment(txId, 2)).rejects.toThrow(
        'generation failed',
      );

      const { transaction, release } = await handler.getQueuedTransaction(txId);
      release();
      expect(transaction.coordinator).toEqual(-1);
    });

    /**
     * @target MultiSigHandler.generateCommitment should not generate
     * commitment when the requester does not have the turn
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance with the tx in its queue
     * - Set system time to the turn of guard 0
     * - Call generateCommitment for coordinator 2
     * @expected
     * - generateCommitment should return false
     * - sendMessage should not have been called
     * - The tx should have no coordinator, commitment secret or commitments
     */
    it('should not generate commitment when the requester does not have the turn', async () => {
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[1],
        vi.fn(),
        testPubs,
      );
      const sendMessage = vi
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .spyOn(handler as any, 'sendMessage')
        .mockResolvedValue(undefined);
      await TestUtils.addTx(handler, reduced, requiredSings, boxes, dataBoxes);

      vi.setSystemTime(0);
      expect(await handler.generateCommitment(txId, 2)).toEqual(false);

      expect(sendMessage).not.toHaveBeenCalled();
      const { transaction, release } = await handler.getQueuedTransaction(txId);
      release();
      expect(transaction.coordinator).toEqual(-1);
      expect(transaction.secret).toBeUndefined();
      expect(transaction.commitments).toEqual({});
    });

    /**
     * @target MultiSigHandler.generateCommitment should not generate
     * commitment when the turn changes while the transaction is locked
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance with the tx in its queue
     * - Set system time to 0
     * - Hold the semaphore by getting the queued tx
     * - Call generateCommitment for coordinator 0 and as coordinator itself
     * - Set system time to turnTime and release the semaphore
     * @expected
     * - Both generateCommitment calls should return false
     * - The tx should have no coordinator, commitment secret or commitments
     * - sendMessage should not have been called
     */
    it('should not generate commitment when the turn changes while the transaction is locked', async () => {
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      const sendMessage = vi
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .spyOn(handler as any, 'sendMessage')
        .mockResolvedValue(undefined);
      await TestUtils.addTx(handler, reduced, requiredSings, boxes, dataBoxes);

      vi.setSystemTime(0);
      const { transaction, release } = await handler.getQueuedTransaction(txId);
      const fromCoordinator = handler.generateCommitment(txId, 0);
      const fromSelf = handler.generateCommitment(txId);
      await new Promise((resolve) => setTimeout(resolve, 10));
      vi.setSystemTime(turnTime);
      release();

      expect(await fromCoordinator).toEqual(false);
      expect(await fromSelf).toEqual(false);
      expect(transaction.coordinator).toEqual(-1);
      expect(transaction.secret).toBeUndefined();
      expect(transaction.commitments).toEqual({});
      expect(sendMessage).not.toHaveBeenCalled();
    });
  });

  describe('handleCommitmentHash', () => {
    /**
     * @target MultiSigHandler.handleCommitmentHash should do nothing if not his turn
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance
     * - Call addTx with a test transaction, required signs, boxes, and dataBoxes
     * - Set system time to turnTime
     * - Call handleCommitmentHash with the commitment hash of guard 1
     * @expected
     * - sendMessage should not have been called
     * - The returned transaction should have commitment hashes length equal to 0
     */
    it('should do nothing if not his turn', async () => {
      // - Generate a MultiSigHandler instance
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      const mockedSendMessage = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(
        mockedSendMessage,
      );
      // - Call addTx with a test transaction, required signs, boxes, and
      //   dataBoxes
      await TestUtils.addTx(handler, reduced, requiredSings, boxes, dataBoxes);

      // - Set system time to turnTime
      vi.setSystemTime(turnTime);
      // - Call handleCommitmentHash with the commitment hash of guard 1
      await handler.handleCommitmentHash('0', otherCommitmentHashPayload, 0);
      expect(mockedSendMessage).not.toHaveBeenCalled();
      const { transaction } = await handler.getQueuedTransaction(
        reduced.unsigned_tx().id().to_str(),
      );
      expect(Object.values(transaction.commitments).length).toEqual(0);
    });

    /**
     * @target MultiSigHandler.handleCommitmentHash should add the commitment hash to the tx
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance
     * - Call addTx with a test transaction, required signs, boxes, and dataBoxes
     * - Set system time to 0
     * - Call generateCommitment as coordinator
     * - Call handleCommitmentHash with the commitment hash of guard 1
     * @expected
     * - sendMessage should not have been called
     * - The returned transaction should have commitment hashes length equal
     *   to 2
     */
    it('should add the commitment hash to the tx', async () => {
      // - Generate a MultiSigHandler instance
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      const mockedSendMessage = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(
        mockedSendMessage,
      );
      // - Call addTx with a test transaction, required signs, boxes, and
      //   dataBoxes
      await TestUtils.addTx(handler, reduced, requiredSings, boxes, dataBoxes);

      // - Set system time to 0
      vi.setSystemTime(0);
      // - Call generateCommitment as coordinator
      await handler.generateCommitment(reduced.unsigned_tx().id().to_str());
      // - Call handleCommitmentHash with the commitment hash of guard 1
      await handler.handleCommitmentHash('1', otherCommitmentHashPayload, 1);
      expect(mockedSendMessage).not.toHaveBeenCalled();
      const { transaction } = await handler.getQueuedTransaction(
        reduced.unsigned_tx().id().to_str(),
      );
      expect(Object.keys(transaction.commitmentHashes).length).toEqual(2);
    });

    /**
     * @target MultiSigHandler.handleCommitmentHash should send lock to the proper
     * peers
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate 7 MultiSigHandler instances connected by a simulated sender
     * - Mock handleLock of the peers
     * - Call addTx with a test transaction, required signs, boxes, and dataBoxes
     *   for all handlers
     * - Set system time to 0
     * - Call generateCommitment for coordinator 0 on the first 6 handlers
     * @expected
     * - handleLock should have been called with the lock of the 6 committed
     *   guards on the 5 committed peers
     * - handleLock should not have been called on the guard that did not commit
     */
    it('should send lock to the proper peers', async () => {
      // - Generate 7 MultiSigHandler instances connected by a simulated sender
      const simulatedSender = new SenderSimulated();
      const handlers = await Promise.all(
        testSecrets
          .slice(0, 7)
          .map((secret) =>
            TestUtils.generateMultiSigHandlerInstance(
              secret,
              simulatedSender.simulatedSender,
              testPubs,
            ),
          ),
      );
      await simulatedSender.changeHandlers(handlers);
      // - Mock handleLock of the peers
      const handleLockSpies = handlers.map((handler) =>
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        vi.spyOn(handler as any, 'handleLock').mockResolvedValue(undefined),
      );
      // - Call addTx with a test transaction, required signs, boxes, and
      //   dataBoxes for all handlers
      // - Set system time to 0
      vi.setSystemTime(0);
      await Promise.all(
        handlers.map((handler) =>
          TestUtils.addTx(handler, reduced, requiredSings, boxes, dataBoxes),
        ),
      );

      // - Call generateCommitment for coordinator 0 on the first 6 handlers
      await handlers[0].generateCommitment(txId);
      for (const handler of handlers.slice(1, 6)) {
        await handler.generateCommitment(txId, 0);
      }

      await vi.waitFor(() => {
        handleLockSpies.slice(1, 6).forEach((spy) => {
          expect(spy).toHaveBeenCalledTimes(1);
          expect((spy.mock.calls[0][1] as LockPayload).committedInds).toEqual([
            0, 1, 2, 3, 4, 5,
          ]);
        });
      });
      expect(handleLockSpies[0]).not.toHaveBeenCalled();
      expect(handleLockSpies[6]).not.toHaveBeenCalled();
    });

    /**
     * @target MultiSigHandler.handleCommitmentHash should lock the signer set with
     * simulated data of the absent guards and without any real commitment
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance and mock sendMessage
     * - Spy the empty prover to capture the hint bag it signs with
     * - Call addTx with a test transaction, 6 required signs, boxes, and
     *   dataBoxes
     * - Set system time to 0
     * - Call generateCommitment as coordinator
     * - Call handleCommitmentHash with the commitment hashes of guards 1 to 5
     * @expected
     * - sendMessage should have been called once with Lock for the 5 committed
     *   peers
     * - The lock should contain the committed guards and exactly the simulated
     *   data of the 4 absent guards
     * - The captured hint bag should have no real commitment point, no secret
     *   hint and no commitment of an absent guard
     */
    it('should lock the signer set with simulated data of the absent guards and without any real commitment', async () => {
      // - Generate a MultiSigHandler instance and mock sendMessage
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      const mockedSendMessage = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(
        mockedSendMessage,
      );
      // - Spy the empty prover to capture the hint bag it signs with
      const emptyProver = MultiSigUtils.getEmptyProver();
      const capturedBags: CommitmentJson[] = [];
      vi.spyOn(MultiSigUtils, 'getEmptyProver').mockReturnValue({
        sign_reduced_transaction_multi: (
          tx: ReducedTransaction,
          bag: TransactionHintsBag,
        ) => {
          capturedBags.push(bag.to_json() as CommitmentJson);
          return emptyProver.sign_reduced_transaction_multi(tx, bag);
        },
      } as unknown as Wallet);
      // - Call addTx with a test transaction, 6 required signs, boxes, and
      //   dataBoxes
      await TestUtils.addTx(handler, reduced, requiredSings, boxes, dataBoxes);

      // - Set system time to 0
      vi.setSystemTime(0);
      // - Call generateCommitment as coordinator
      await handler.generateCommitment(txId);
      const { transaction, release } = await handler.getQueuedTransaction(txId);
      release();
      const commitments = [1, 2, 3, 4, 5].map((ind) => ({
        ind,
        commitment: TestUtils.generatePeerCommitment(testPubs[ind]),
      }));
      for (const { ind, commitment } of commitments) {
        // - Call handleCommitmentHash with the commitment hashes of guards 1 to 5
        await handler.handleCommitmentHash(
          `${ind}`,
          TestUtils.generateCommitmentHashPayload(txId, commitment),
          ind,
        );
      }

      const lockCalls = mockedSendMessage.mock.calls.filter(
        (args) => args[0] === MessageType.Lock,
      );
      expect(lockCalls.length).toEqual(1);
      const [, lock, peerIds] = lockCalls[0] as [string, LockPayload, string[]];
      const peers = await handler.peersWithIds();
      expect(peerIds).toEqual(peers.slice(1, 6).map((peer) => peer.id));
      expect(lock.committedInds).toEqual([0, 1, 2, 3, 4, 5]);
      expect(
        lock.simulated.map((cmt) =>
          Object.values(cmt).map((entries) =>
            entries.map((entry) => entry.position),
          ),
        ),
      ).toEqual(
        [6, 7, 8, 9].map((ind) => [[TestUtils.positionOf(testPubs[ind])]]),
      );
      expect(capturedBags.length).toEqual(1);
      const realPoints = [
        transaction.commitments[testPubs[0]],
        ...commitments.map(({ commitment }) => commitment),
      ].flatMap((commitment) =>
        Object.values(commitment).flatMap((entries) =>
          entries.map((entry) => entry.a),
        ),
      );
      const bagHints = Object.values(capturedBags[0].publicHints).flat();
      bagHints.forEach((hint) => {
        expect(realPoints).not.toContain(hint.a);
        expect(hint.secret).toBeUndefined();
        expect(testPubs.slice(0, 6)).toContain(hint.pubkey.h);
      });
      Object.values(capturedBags[0].secretHints).forEach((hints) =>
        expect(hints).toEqual([]),
      );
    });

    /**
     * @target MultiSigHandler.handleCommitmentHash should not lock when the turn of
     * this guard is over
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance and mock its native signers
     * - Call addTx with a test transaction, 2 required signs, boxes, and dataBoxes
     * - Set system time to 0
     * - Call generateCommitment as coordinator
     * - Set system time to turnTime
     * - Call handleCommitmentHash with the commitment hash of guard 1
     * @expected
     * - The native signer should not have been called
     * - The tx should still have its commitment secret
     * - sendMessage should not have been called
     */
    it('should not lock when the turn of this guard is over', async () => {
      // - Generate a MultiSigHandler instance and mock its native signers
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      const mockedSendMessage = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(
        mockedSendMessage,
      );
      const nativeSign = vi
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .spyOn((handler as any).getProver(), 'sign_reduced_transaction_multi')
        .mockReturnValue({} as Transaction);
      vi.spyOn(MultiSigUtils, 'getEmptyProver').mockReturnValue({
        sign_reduced_transaction_multi: () => ({}) as Transaction,
      } as unknown as Wallet);
      vi.spyOn(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (handler as any).multiSigUtilsInstance,
        'extract_hints',
      ).mockResolvedValue(TransactionHintsBag.empty());
      // - Call addTx with a test transaction, 2 required signs, boxes, and
      //   dataBoxes
      await TestUtils.addTx(handler, reduced, 2, boxes, dataBoxes);

      // - Set system time to 0
      vi.setSystemTime(0);
      // - Call generateCommitment as coordinator
      await handler.generateCommitment(txId);
      // - Set system time to turnTime
      vi.setSystemTime(turnTime);
      // - Call handleCommitmentHash with the commitment hash of guard 1
      await handler.handleCommitmentHash('1', otherCommitmentHashPayload, 1);

      expect(nativeSign).not.toHaveBeenCalled();
      const { transaction, release } = await handler.getQueuedTransaction(txId);
      release();
      expect(transaction.secret).toBeDefined();
      expect(mockedSendMessage).not.toHaveBeenCalled();
    });

    /**
     * @target MultiSigHandler.handleCommitmentHash should free the slot when
     * locking fails
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance and mock sendMessage
     * - Mock its native signers
     * - Mock the creation of stand-in commitments to throw once
     * - Call addTx with a test transaction, 2 required signs, boxes, and
     *   dataBoxes
     * - Set system time to 0
     * - Call generateCommitment as coordinator
     * - Call handleCommitmentHash with the commitment hash of guard 1
     * - Call handleCommitmentHash with the commitment hash of guard 2
     * @expected
     * - After the failure the hash of guard 1 should not be recorded, no lock
     *   should be stored and sendMessage should not have been called
     * - After the second commitment sendMessage should have been called once
     *   with Lock for guards 0 and 2
     */
    it('should free the slot when locking fails', async () => {
      // - Generate a MultiSigHandler instance and mock sendMessage
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      const mockedSendMessage = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(
        mockedSendMessage,
      );
      // - Mock its native signers
      TestUtils.mockNativeSigning(handler);
      vi.spyOn(
        MultiSigUtils,
        // - Mock the creation of stand-in commitments to throw once
        'standInCommitmentsToHintBag',
      ).mockImplementationOnce(() => {
        throw new Error('simulation failed');
      });
      // - Call addTx with a test transaction, 2 required signs, boxes, and
      //   dataBoxes
      await TestUtils.addTx(handler, reduced, 2, boxes, dataBoxes);

      // - Set system time to 0
      vi.setSystemTime(0);
      // - Call generateCommitment as coordinator
      await handler.generateCommitment(txId);
      // - Call handleCommitmentHash with the commitment hash of guard 1
      await handler.handleCommitmentHash('1', otherCommitmentHashPayload, 1);

      const { transaction, release } = await handler.getQueuedTransaction(txId);
      release();
      expect(transaction.commitmentHashes[testPubs[1]]).toBeUndefined();
      expect(transaction.lock).toBeUndefined();
      expect(mockedSendMessage).not.toHaveBeenCalled();

      // - Call handleCommitmentHash with the commitment hash of guard 2
      await handler.handleCommitmentHash(
        '2',
        TestUtils.generateCommitmentHashPayload(
          txId,
          TestUtils.generatePeerCommitment(testPubs[2]),
        ),
        2,
      );
      const lockCalls = mockedSendMessage.mock.calls.filter(
        (args) => args[0] === MessageType.Lock,
      );
      expect(lockCalls.length).toEqual(1);
      expect((lockCalls[0][1] as LockPayload).committedInds).toEqual([0, 2]);
    });
  });

  describe('handleLock', () => {
    /**
     * @target MultiSigHandler.handleLock should store a valid lock and reveal
     * the commitment to the coordinator
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance and mock sendMessage
     * - Call addTx with a test transaction, 2 required signs, boxes, and
     *   dataBoxes
     * - Set system time to 0
     * - Call generateCommitment for coordinator 0
     * - Call handleLock with a lock of guard 0 and this guard from guard 0
     * @expected
     * - The tx should store the lock
     * - sendMessage should have been called with Reveal, holding the
     *   commitment of this guard, for the coordinator
     */
    it('should store a valid lock and reveal the commitment to the coordinator', async () => {
      // - Generate a MultiSigHandler instance and mock sendMessage
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[1],
        vi.fn(),
        testPubs,
      );
      const mockedSendMessage = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(
        mockedSendMessage,
      );
      // - Call addTx with a test transaction, 2 required signs, boxes, and
      //   dataBoxes
      await TestUtils.addTx(handler, reduced, 2, boxes, dataBoxes);

      // - Set system time to 0
      vi.setSystemTime(0);
      const { lock, myCommitment, transaction } = await TestUtils.commitAndLock(
        handler,
        txId,
      );

      // - Call generateCommitment for coordinator 0
      // - Call handleLock with a lock of guard 0 and this guard from guard 0
      expect(transaction.lock).toEqual(lock);
      expect(mockedSendMessage).toHaveBeenCalledWith(
        MessageType.Reveal,
        { txId, commitment: myCommitment },
        ['0'],
        expect.anything(),
      );
    });

    /**
     * @target MultiSigHandler.handleLock should reject a second lock for the
     * same commitment
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance and mock sendMessage
     * - Call addTx with a test transaction, 2 required signs, boxes, and
     *   dataBoxes
     * - Set system time to 0
     * - Generate the commitment and accept a lock
     * - Call handleLock with another valid lock holding the same hash of this
     *   guard
     * @expected
     * - sendMessage should have been called once with Reveal
     * - The tx should still store the first lock
     */
    it('should reject a second lock for the same commitment', async () => {
      // - Generate a MultiSigHandler instance and mock sendMessage
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[1],
        vi.fn(),
        testPubs,
      );
      const mockedSendMessage = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(
        mockedSendMessage,
      );
      // - Call addTx with a test transaction, 2 required signs, boxes, and
      //   dataBoxes
      await TestUtils.addTx(handler, reduced, 2, boxes, dataBoxes);

      // - Set system time to 0
      vi.setSystemTime(0);
      const { lock, myCommitment, coordinatorCommitment, transaction } =
        // - Generate the commitment and accept a lock
        await TestUtils.commitAndLock(handler, txId);
      const secondLock = TestUtils.generateLockPayload(
        txId,
        [0, 1],
        [coordinatorCommitment, myCommitment],
      );
      // - Call handleLock with another valid lock holding the same hash of this
      //   guard
      await handler.handleLock('0', secondLock, 0);

      expect(
        mockedSendMessage.mock.calls.filter(
          (args) => args[0] === MessageType.Reveal,
        ).length,
      ).toEqual(1);
      expect(transaction.lock).toEqual(lock);
    });

    /**
     * @target MultiSigHandler.handleLock should reject a lock from a guard that
     * does not hold the turn
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance and mock sendMessage
     * - Call addTx with a test transaction, 2 required signs, boxes, and
     *   dataBoxes
     * - Set system time to 0
     * - Call generateCommitment for coordinator 0
     * - Call handleLock with a valid lock from guard 2
     * @expected
     * - The tx should store no lock
     * - sendMessage should not have been called with Reveal
     */
    it('should reject a lock from a guard that does not hold the turn', async () => {
      // - Generate a MultiSigHandler instance and mock sendMessage
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[1],
        vi.fn(),
        testPubs,
      );
      const mockedSendMessage = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(
        mockedSendMessage,
      );
      // - Call addTx with a test transaction, 2 required signs, boxes, and
      //   dataBoxes
      await TestUtils.addTx(handler, reduced, 2, boxes, dataBoxes);

      // - Set system time to 0
      vi.setSystemTime(0);
      // - Call generateCommitment for coordinator 0
      await handler.generateCommitment(txId, 0);
      const { transaction, release } = await handler.getQueuedTransaction(txId);
      release();
      const lock = TestUtils.generateLockPayload(
        txId,
        [2, 1],
        [
          TestUtils.generatePeerCommitment(testPubs[2]),
          transaction.commitments[testPubs[1]],
        ],
      );
      // - Call handleLock with a valid lock from guard 2
      await handler.handleLock('2', lock, 2);

      expect(transaction.lock).toBeUndefined();
      expect(
        mockedSendMessage.mock.calls.filter(
          (args) => args[0] === MessageType.Reveal,
        ).length,
      ).toEqual(0);
    });

    /**
     * @target MultiSigHandler.handleLock should reject a lock that does not
     * contain the commitment hash of this guard
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance and mock sendMessage
     * - Call addTx with a test transaction, 2 required signs, boxes, and
     *   dataBoxes
     * - Set system time to 0
     * - Call generateCommitment for coordinator 0
     * - Call handleLock with a lock holding another hash for this guard
     * @expected
     * - The tx should store no lock
     * - sendMessage should not have been called with Reveal
     */
    it('should reject a lock that does not contain the commitment hash of this guard', async () => {
      // - Generate a MultiSigHandler instance and mock sendMessage
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[1],
        vi.fn(),
        testPubs,
      );
      const mockedSendMessage = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(
        mockedSendMessage,
      );
      // - Call addTx with a test transaction, 2 required signs, boxes, and
      //   dataBoxes
      await TestUtils.addTx(handler, reduced, 2, boxes, dataBoxes);

      // - Set system time to 0
      vi.setSystemTime(0);
      // - Call generateCommitment for coordinator 0
      await handler.generateCommitment(txId, 0);
      const { transaction, release } = await handler.getQueuedTransaction(txId);
      release();
      const lock = TestUtils.generateLockPayload(
        txId,
        [0, 1],
        [
          TestUtils.generatePeerCommitment(testPubs[0]),
          TestUtils.generatePeerCommitment(testPubs[1]),
        ],
      );
      // - Call handleLock with a lock holding another hash for this guard
      await handler.handleLock('0', lock, 0);

      expect(transaction.lock).toBeUndefined();
      expect(
        mockedSendMessage.mock.calls.filter(
          (args) => args[0] === MessageType.Reveal,
        ).length,
      ).toEqual(0);
    });

    /**
     * @target MultiSigHandler.handleLock should reject a lock with an invalid
     * committed set
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance and mock sendMessage
     * - Call addTx with a test transaction, 2 required signs, boxes, and
     *   dataBoxes
     * - Set system time to 0
     * - Call generateCommitment for coordinator 0
     * - Call handleLock with locks which duplicate a committed index, have an
     *   out-of-range index and have a wrong number of simulated entries
     * @expected
     * - The tx should store no lock
     * - sendMessage should not have been called with Reveal
     */
    it('should reject a lock with an invalid committed set', async () => {
      // - Generate a MultiSigHandler instance and mock sendMessage
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[1],
        vi.fn(),
        testPubs,
      );
      const mockedSendMessage = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(
        mockedSendMessage,
      );
      // - Call addTx with a test transaction, 2 required signs, boxes, and
      //   dataBoxes
      await TestUtils.addTx(handler, reduced, 2, boxes, dataBoxes);

      // - Set system time to 0
      vi.setSystemTime(0);
      // - Call generateCommitment for coordinator 0
      await handler.generateCommitment(txId, 0);
      const { transaction, release } = await handler.getQueuedTransaction(txId);
      release();
      const myCommitment = transaction.commitments[testPubs[1]];
      const coordinatorCommitment = TestUtils.generatePeerCommitment(
        testPubs[0],
      );
      const validLock = TestUtils.generateLockPayload(
        txId,
        [0, 1],
        [coordinatorCommitment, myCommitment],
      );
      const invalidLocks = [
        { ...validLock, committedInds: [1, 1] },
        { ...validLock, committedInds: [0, testPubs.length] },
        {
          ...validLock,
          simulated: validLock.simulated.slice(1),
          simulatedProofs: validLock.simulatedProofs.slice(1),
        },
      ];
      for (const invalidLock of invalidLocks) {
        // - Call handleLock with locks which duplicate a committed index, have
        //   an out-of-range index and have a wrong number of simulated entries
        await handler.handleLock('0', invalidLock, 0);
      }

      expect(transaction.lock).toBeUndefined();
      expect(
        mockedSendMessage.mock.calls.filter(
          (args) => args[0] === MessageType.Reveal,
        ).length,
      ).toEqual(0);
    });

    /**
     * @target MultiSigHandler.handleLock should reject a lock from a turn holder
     * that is not the coordinator of the transaction
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance and mock sendMessage
     * - Call addTx with a test transaction, 2 required signs, boxes, and
     *   dataBoxes
     * - Set system time to 0
     * - Call generateCommitment for coordinator 0
     * - Set system time to the turn of guard 2
     * - Call handleLock with a valid lock from guard 2
     * @expected
     * - The tx should store no lock
     * - sendMessage should not have been called with Reveal
     */
    it('should reject a lock from a turn holder that is not the coordinator of the transaction', async () => {
      // - Generate a MultiSigHandler instance and mock sendMessage
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[1],
        vi.fn(),
        testPubs,
      );
      const mockedSendMessage = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(
        mockedSendMessage,
      );
      // - Call addTx with a test transaction, 2 required signs, boxes, and
      //   dataBoxes
      await TestUtils.addTx(handler, reduced, 2, boxes, dataBoxes);

      // - Set system time to 0
      vi.setSystemTime(0);
      // - Call generateCommitment for coordinator 0
      await handler.generateCommitment(txId, 0);
      const { transaction, release } = await handler.getQueuedTransaction(txId);
      release();
      // - Set system time to the turn of guard 2
      vi.setSystemTime(2 * turnTime);
      const lock = TestUtils.generateLockPayload(
        txId,
        [2, 1],
        [
          TestUtils.generatePeerCommitment(testPubs[2]),
          transaction.commitments[testPubs[1]],
        ],
      );
      // - Call handleLock with a valid lock from guard 2
      await handler.handleLock('2', lock, 2);

      expect(transaction.lock).toBeUndefined();
      expect(
        mockedSendMessage.mock.calls.filter(
          (args) => args[0] === MessageType.Reveal,
        ).length,
      ).toEqual(0);
    });
  });

  describe('handleReveal', () => {
    /**
     * @target MultiSigHandler.handleReveal should reject a reveal whose
     * commitment hash does not match the locked hash
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance and mock its native signers
     * - Call addTx with a test transaction, 2 required signs, boxes, and
     *   dataBoxes
     * - Set system time to 0
     * - Call generateCommitment as coordinator
     * - Call handleCommitmentHash with the hash of a commitment of guard 1 to lock
     * - Call handleReveal with another commitment of guard 1
     * @expected
     * - The revealed commitment should not be recorded
     * - The native signer should not have been called
     * - sendMessage should not have been called with InitiateSign
     */
    it('should reject a reveal whose commitment hash does not match the locked hash', async () => {
      // - Generate a MultiSigHandler instance and mock its native signers
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      const mockedSendMessage = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(
        mockedSendMessage,
      );
      const nativeSign = TestUtils.mockNativeSigning(handler);
      // - Call addTx with a test transaction, 2 required signs, boxes, and
      //   dataBoxes
      await TestUtils.addTx(handler, reduced, 2, boxes, dataBoxes);

      // - Set system time to 0
      vi.setSystemTime(0);
      // - Call generateCommitment as coordinator
      await handler.generateCommitment(txId);
      const lockedCommitment = TestUtils.generatePeerCommitment(testPubs[1]);
      // - Call handleCommitmentHash with the hash of a commitment of guard 1 to
      //   lock
      await handler.handleCommitmentHash(
        '1',
        TestUtils.generateCommitmentHashPayload(txId, lockedCommitment),
        1,
      );
      // - Call handleReveal with another commitment of guard 1
      await handler.handleReveal(
        '1',
        { txId, commitment: TestUtils.generatePeerCommitment(testPubs[1]) },
        1,
      );

      const { transaction, release } = await handler.getQueuedTransaction(txId);
      release();
      expect(transaction.commitments[testPubs[1]]).toBeUndefined();
      expect(nativeSign).not.toHaveBeenCalled();
      expect(
        mockedSendMessage.mock.calls.filter(
          (args) => args[0] === MessageType.InitiateSign,
        ).length,
      ).toEqual(0);
    });

    /**
     * @target MultiSigHandler.handleReveal should reject a reveal whose
     * positions differ from the positions sent with the hash
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance and mock its native signers
     * - Call addTx with a test transaction, 2 required signs, boxes, and
     *   dataBoxes
     * - Set system time to 0
     * - Call generateCommitment as coordinator
     * - Call handleCommitmentHash with the hash of a commitment of guard 1 but
     *   with other positions, to lock
     * - Call handleReveal with the commitment of the locked hash
     * @expected
     * - The revealed commitment should not be recorded
     * - The native signer should not have been called
     * - sendMessage should not have been called with InitiateSign
     */
    it('should reject a reveal whose positions differ from the positions sent with the hash', async () => {
      // - Generate a MultiSigHandler instance and mock its native signers
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      const mockedSendMessage = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(
        mockedSendMessage,
      );
      const nativeSign = TestUtils.mockNativeSigning(handler);
      // - Call addTx with a test transaction, 2 required signs, boxes, and
      //   dataBoxes
      await TestUtils.addTx(handler, reduced, 2, boxes, dataBoxes);

      // - Set system time to 0
      vi.setSystemTime(0);
      // - Call generateCommitment as coordinator
      await handler.generateCommitment(txId);
      const lockedCommitment = TestUtils.generatePeerCommitment(testPubs[1]);
      // - Call handleCommitmentHash with the hash of a commitment of guard 1 but
      //   with other positions, to lock
      await handler.handleCommitmentHash(
        '1',
        {
          ...TestUtils.generateCommitmentHashPayload(txId, lockedCommitment),
          positions: MultiSigUtils.commitmentPositions(
            TestUtils.generatePeerCommitment(testPubs[2]),
          ),
        },
        1,
      );
      // - Call handleReveal with the commitment of the locked hash
      await handler.handleReveal(
        '1',
        { txId, commitment: lockedCommitment },
        1,
      );

      const { transaction, release } = await handler.getQueuedTransaction(txId);
      release();
      expect(transaction.commitments[testPubs[1]]).toBeUndefined();
      expect(nativeSign).not.toHaveBeenCalled();
      expect(
        mockedSendMessage.mock.calls.filter(
          (args) => args[0] === MessageType.InitiateSign,
        ).length,
      ).toEqual(0);
    });

    /**
     * @target MultiSigHandler.handleReveal should ignore a reveal from a guard
     * that is not committed
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance and mock its native signers
     * - Call addTx with a test transaction, 2 required signs, boxes, and
     *   dataBoxes
     * - Set system time to 0
     * - Call generateCommitment as coordinator
     * - Call handleCommitmentHash with the commitment hash of guard 1 to lock
     * - Call handleReveal with a commitment of guard 3, which is not committed
     * @expected
     * - The tx should hold only the commitment of guard 0
     * - The native signer should not have been called
     * - sendMessage should not have been called with InitiateSign
     */
    it('should ignore a reveal from a guard that is not committed', async () => {
      // - Generate a MultiSigHandler instance and mock its native signers
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      const mockedSendMessage = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(
        mockedSendMessage,
      );
      const nativeSign = TestUtils.mockNativeSigning(handler);
      // - Call addTx with a test transaction, 2 required signs, boxes, and
      //   dataBoxes
      await TestUtils.addTx(handler, reduced, 2, boxes, dataBoxes);

      // - Set system time to 0
      vi.setSystemTime(0);
      // - Call generateCommitment as coordinator
      await handler.generateCommitment(txId);
      // - Call handleCommitmentHash with the commitment hash of guard 1 to lock
      await handler.handleCommitmentHash('1', otherCommitmentHashPayload, 1);
      // - Call handleReveal with a commitment of guard 3, which is not
      //   committed
      await handler.handleReveal(
        '3',
        { txId, commitment: TestUtils.generatePeerCommitment(testPubs[3]) },
        3,
      );

      const { transaction, release } = await handler.getQueuedTransaction(txId);
      release();
      expect(Object.keys(transaction.commitments)).toEqual([testPubs[0]]);
      expect(nativeSign).not.toHaveBeenCalled();
      expect(
        mockedSendMessage.mock.calls.filter(
          (args) => args[0] === MessageType.InitiateSign,
        ).length,
      ).toEqual(0);
    });

    /**
     * @target MultiSigHandler.handleReveal should sign once and initiate sign
     * when all committed peers revealed
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance and mock its native signers
     * - Call addTx with a test transaction, 3 required signs, boxes, and
     *   dataBoxes
     * - Set system time to 0
     * - Call generateCommitment as coordinator
     * - Call handleCommitmentHash with the commitment hashes of guards 1 and 2
     * - Call handleReveal with the commitment of guard 1
     * - Call handleReveal with the commitment of guard 2
     * @expected
     * - The native signer should not have been called after the first reveal
     * - The native signer should have been called once after the last reveal
     * - sendMessage should have been called once with InitiateSign holding
     *   exactly the tx id and the commitments of the committed guards
     */
    it('should sign once and initiate sign when all committed peers revealed', async () => {
      // - Generate a MultiSigHandler instance and mock its native signers
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      const mockedSendMessage = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(
        mockedSendMessage,
      );
      const nativeSign = TestUtils.mockNativeSigning(handler);
      // - Call addTx with a test transaction, 3 required signs, boxes, and
      //   dataBoxes
      await TestUtils.addTx(handler, reduced, 3, boxes, dataBoxes);

      // - Set system time to 0
      vi.setSystemTime(0);
      // - Call generateCommitment as coordinator
      await handler.generateCommitment(txId);
      const { transaction, release } = await handler.getQueuedTransaction(txId);
      release();
      const myCommitment = transaction.commitments[testPubs[0]];
      const commitments = [1, 2].map((ind) =>
        TestUtils.generatePeerCommitment(testPubs[ind]),
      );
      for (const ind of [1, 2]) {
        // - Call handleCommitmentHash with the commitment hashes of guards 1 and 2
        await handler.handleCommitmentHash(
          `${ind}`,
          TestUtils.generateCommitmentHashPayload(txId, commitments[ind - 1]),
          ind,
        );
      }
      // - Call handleReveal with the commitment of guard 1
      await handler.handleReveal('1', { txId, commitment: commitments[0] }, 1);
      expect(nativeSign).not.toHaveBeenCalled();
      // - Call handleReveal with the commitment of guard 2
      await handler.handleReveal('2', { txId, commitment: commitments[1] }, 2);

      expect(nativeSign).toHaveBeenCalledTimes(1);
      const initiateSignCalls = mockedSendMessage.mock.calls.filter(
        (args) => args[0] === MessageType.InitiateSign,
      );
      expect(initiateSignCalls.length).toEqual(1);
      expect(initiateSignCalls[0][1]).toEqual({
        txId,
        cmts: [myCommitment, ...commitments],
      });
    });

    /**
     * @target MultiSigHandler.handleReveal should not reuse the commitment when
     * signing fails after using it
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance and mock its native signers
     * - Mock hint extraction to succeed for the simulation and then fail
     * - Call addTx with a test transaction, 2 required signs, boxes, and
     *   dataBoxes
     * - Set system time to 0
     * - Call generateCommitment as coordinator
     * - Call handleCommitmentHash with the commitment hash of guard 1 to lock
     * - Call handleReveal with the commitment of guard 1
     * @expected
     * - The native signer should have been called once
     * - The tx should have no commitment secret
     * - sendMessage should not have been called with InitiateSign
     */
    it('should not reuse the commitment when signing fails after using it', async () => {
      // - Generate a MultiSigHandler instance and mock its native signers
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      const mockedSendMessage = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(
        mockedSendMessage,
      );
      const nativeSign = TestUtils.mockNativeSigning(handler);
      vi.spyOn(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (handler as any).multiSigUtilsInstance,
        // - Mock hint extraction to succeed for the simulation and then fail
        'extract_hints',
      )
        .mockReset()
        .mockResolvedValueOnce(TransactionHintsBag.empty())
        .mockRejectedValueOnce(new Error('extraction failed'));
      // - Call addTx with a test transaction, 2 required signs, boxes, and
      //   dataBoxes
      await TestUtils.addTx(handler, reduced, 2, boxes, dataBoxes);

      // - Set system time to 0
      vi.setSystemTime(0);
      // - Call generateCommitment as coordinator
      await handler.generateCommitment(txId);
      // - Call handleCommitmentHash with the commitment hash of guard 1 to lock
      await handler.handleCommitmentHash('1', otherCommitmentHashPayload, 1);
      // - Call handleReveal with the commitment of guard 1
      await handler.handleReveal('1', { txId, commitment: otherCommitment }, 1);

      const { transaction, release } = await handler.getQueuedTransaction(txId);
      release();
      expect(nativeSign).toHaveBeenCalledTimes(1);
      expect(transaction.secret).toBeUndefined();
      expect(
        mockedSendMessage.mock.calls.filter(
          (args) => args[0] === MessageType.InitiateSign,
        ).length,
      ).toEqual(0);
    });
  });

  describe('initiateSign', () => {
    /**
     * @target MultiSigHandler.initiateSign should sign only once with each
     * generated commitment
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance and mock its native signer
     * - Call addTx with a test transaction, 2 required signs, boxes, and
     *   dataBoxes
     * - Set system time to 0
     * - Generate a commitment for coordinator 0 and accept a lock
     * - Call initiateSign twice with the locked commitments
     * - Generate a fresh commitment, accept a new lock and call initiateSign
     * @expected
     * - The native signer should have been called once before the fresh
     *   commitment and once after it
     * - sendMessage should have been called once with Sign before the fresh
     *   commitment and once after it
     */
    it('should sign only once with each generated commitment', async () => {
      // - Generate a MultiSigHandler instance and mock its native signer
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[1],
        vi.fn(),
        testPubs,
      );
      const mockedSendMessage = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(
        mockedSendMessage,
      );
      const nativeSign = TestUtils.mockNativeSigning(handler);
      // - Call addTx with a test transaction, 2 required signs, boxes, and
      //   dataBoxes
      await TestUtils.addTx(handler, reduced, 2, boxes, dataBoxes);

      // - Set system time to 0
      vi.setSystemTime(0);
      // - Generate a commitment for coordinator 0 and accept a lock
      const first = await TestUtils.commitAndLock(handler, txId);
      const firstPayload = {
        txId,
        cmts: [first.coordinatorCommitment, first.myCommitment],
      };
      // - Call initiateSign twice with the locked commitments
      await handler.initiateSign('0', firstPayload, 0);
      await handler.initiateSign('0', firstPayload, 0);

      const signMessagesCount = () =>
        mockedSendMessage.mock.calls.filter(
          (args) => args[0] === MessageType.Sign,
        ).length;
      expect(nativeSign).toHaveBeenCalledTimes(1);
      expect(signMessagesCount()).toEqual(1);

      // - Generate a fresh commitment, accept a new lock and call initiateSign
      const second = await TestUtils.commitAndLock(handler, txId);
      await handler.initiateSign(
        '0',
        { txId, cmts: [second.coordinatorCommitment, second.myCommitment] },
        0,
      );

      expect(nativeSign).toHaveBeenCalledTimes(2);
      expect(signMessagesCount()).toEqual(2);
    });

    /**
     * @target MultiSigHandler.initiateSign should not reuse the commitment
     * when signing fails after using it
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance and mock its native signer
     * - Mock hint extraction to fail once
     * - Call addTx with a test transaction, 2 required signs, boxes, and
     *   dataBoxes
     * - Set system time to 0
     * - Generate a commitment for coordinator 0 and accept a lock
     * - Call initiateSign twice with the locked commitments
     * @expected
     * - The native signer should have been called once
     * - The tx should have no commitment secret
     * - sendMessage should not have been called with Sign
     */
    it('should not reuse the commitment when signing fails after using it', async () => {
      // - Generate a MultiSigHandler instance and mock its native signer
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[1],
        vi.fn(),
        testPubs,
      );
      const mockedSendMessage = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(
        mockedSendMessage,
      );
      const nativeSign = TestUtils.mockNativeSigning(handler);
      vi.spyOn(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (handler as any).multiSigUtilsInstance,
        // - Mock hint extraction to fail once
        'extract_hints',
      )
        .mockReset()
        .mockRejectedValueOnce(new Error('extraction failed'))
        .mockResolvedValue(TransactionHintsBag.empty());
      // - Call addTx with a test transaction, 2 required signs, boxes, and
      //   dataBoxes
      await TestUtils.addTx(handler, reduced, 2, boxes, dataBoxes);

      // - Set system time to 0
      vi.setSystemTime(0);
      const { coordinatorCommitment, myCommitment, transaction } =
        // - Generate a commitment for coordinator 0 and accept a lock
        await TestUtils.commitAndLock(handler, txId);
      const payload = { txId, cmts: [coordinatorCommitment, myCommitment] };
      // - Call initiateSign twice with the locked commitments
      await handler.initiateSign('0', payload, 0);
      await handler.initiateSign('0', payload, 0);

      expect(nativeSign).toHaveBeenCalledTimes(1);
      expect(transaction.secret).toBeUndefined();
      expect(
        mockedSendMessage.mock.calls.filter(
          (args) => args[0] === MessageType.Sign,
        ).length,
      ).toEqual(0);
    });

    /**
     * @target MultiSigHandler.initiateSign should not sign when the sender is
     * not the coordinator of the transaction
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance and mock its native signer
     * - Call addTx with a test transaction, required signs, boxes, and dataBoxes
     * - Set system time to 0
     * - Generate a commitment for coordinator 0 and accept a lock
     * - Set system time to the turn of guard 2
     * - Call initiateSign from guard 2
     * @expected
     * - The native signer should not have been called
     * - The tx should still have its commitment secret
     */
    it('should not sign when the sender is not the coordinator of the transaction', async () => {
      // - Generate a MultiSigHandler instance and mock its native signer
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[1],
        vi.fn(),
        testPubs,
      );
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(vi.fn());
      const nativeSign = TestUtils.mockNativeSigning(handler);
      // - Call addTx with a test transaction, required signs, boxes, and
      //   dataBoxes
      await TestUtils.addTx(handler, reduced, 2, boxes, dataBoxes);

      // - Set system time to 0
      vi.setSystemTime(0);
      const { coordinatorCommitment, myCommitment, transaction } =
        // - Generate a commitment for coordinator 0 and accept a lock
        await TestUtils.commitAndLock(handler, txId);
      // - Set system time to the turn of guard 2
      vi.setSystemTime(2 * turnTime);
      // - Call initiateSign from guard 2
      await handler.initiateSign(
        '2',
        { txId, cmts: [coordinatorCommitment, myCommitment] },
        2,
      );

      expect(nativeSign).not.toHaveBeenCalled();
      expect(transaction.secret).toBeDefined();
    });

    /**
     * @target MultiSigHandler.initiateSign should not sign when the number of
     * commitments of the request does not match the lock
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance and mock its native signer
     * - Call addTx with a test transaction, 2 required signs, boxes, and
     *   dataBoxes
     * - Set system time to 0
     * - Generate a commitment for coordinator 0 and accept a lock
     * - Call initiateSign with fewer and more commitments than locked
     * @expected
     * - The native signer should not have been called
     * - The tx should still have its commitment secret
     */
    it('should not sign when the number of commitments of the request does not match the lock', async () => {
      // - Generate a MultiSigHandler instance and mock its native signer
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[1],
        vi.fn(),
        testPubs,
      );
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(vi.fn());
      const nativeSign = TestUtils.mockNativeSigning(handler);
      // - Call addTx with a test transaction, 2 required signs, boxes, and
      //   dataBoxes
      await TestUtils.addTx(handler, reduced, 2, boxes, dataBoxes);

      // - Set system time to 0
      vi.setSystemTime(0);
      const { coordinatorCommitment, myCommitment, transaction } =
        // - Generate a commitment for coordinator 0 and accept a lock
        await TestUtils.commitAndLock(handler, txId);
      const invalidPayloads = [
        { txId, cmts: [myCommitment] },
        {
          txId,
          cmts: [coordinatorCommitment, myCommitment, otherCommitment],
        },
      ];
      for (const invalidPayload of invalidPayloads) {
        // - Call initiateSign with fewer and more commitments than locked
        await handler.initiateSign('0', invalidPayload, 0);
      }

      expect(nativeSign).not.toHaveBeenCalled();
      expect(transaction.secret).toBeDefined();
    });

    /**
     * @target MultiSigHandler.initiateSign should not sign when a commitment
     * does not match its locked hash
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance and mock its native signer
     * - Call addTx with a test transaction, 2 required signs, boxes, and
     *   dataBoxes
     * - Set system time to 0
     * - Generate a commitment for coordinator 0 and accept a lock
     * - Call initiateSign with its own commitment and a commitment of the
     *   coordinator other than the locked one
     * @expected
     * - The native signer should not have been called
     * - sendMessage should not have been called with Sign
     */
    it('should not sign when a commitment does not match its locked hash', async () => {
      // - Generate a MultiSigHandler instance and mock its native signer
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[1],
        vi.fn(),
        testPubs,
      );
      const mockedSendMessage = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(
        mockedSendMessage,
      );
      const nativeSign = TestUtils.mockNativeSigning(handler);
      // - Call addTx with a test transaction, 2 required signs, boxes, and
      //   dataBoxes
      await TestUtils.addTx(handler, reduced, 2, boxes, dataBoxes);

      // - Set system time to 0
      vi.setSystemTime(0);
      // - Generate a commitment for coordinator 0 and accept a lock
      const { myCommitment } = await TestUtils.commitAndLock(handler, txId);
      // - Call initiateSign with its own commitment and a commitment of the
      //   coordinator other than the locked one
      await handler.initiateSign(
        '0',
        {
          txId,
          cmts: [TestUtils.generatePeerCommitment(testPubs[0]), myCommitment],
        },
        0,
      );

      expect(nativeSign).not.toHaveBeenCalled();
      expect(
        mockedSendMessage.mock.calls.filter(
          (args) => args[0] === MessageType.Sign,
        ).length,
      ).toEqual(0);
    });

    /**
     * @target MultiSigHandler.initiateSign should not sign when no lock is
     * stored
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance and mock its native signer
     * - Call addTx with a test transaction, 2 required signs, boxes, and
     *   dataBoxes
     * - Set system time to 0
     * - Call generateCommitment for coordinator 0
     * - Call initiateSign with its own commitment and a commitment of the
     *   coordinator
     * @expected
     * - The native signer should not have been called
     * - sendMessage should not have been called with Sign
     */
    it('should not sign when no lock is stored', async () => {
      // - Generate a MultiSigHandler instance and mock its native signer
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[1],
        vi.fn(),
        testPubs,
      );
      const mockedSendMessage = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(
        mockedSendMessage,
      );
      const nativeSign = TestUtils.mockNativeSigning(handler);
      // - Call addTx with a test transaction, 2 required signs, boxes, and
      //   dataBoxes
      await TestUtils.addTx(handler, reduced, 2, boxes, dataBoxes);

      // - Set system time to 0
      vi.setSystemTime(0);
      // - Call generateCommitment for coordinator 0
      await handler.generateCommitment(txId, 0);
      const { transaction, release } = await handler.getQueuedTransaction(txId);
      release();
      // - Call initiateSign with its own commitment and a commitment of the
      //   coordinator
      await handler.initiateSign(
        '0',
        {
          txId,
          cmts: [otherCommitment, transaction.commitments[testPubs[1]]],
        },
        0,
      );

      expect(nativeSign).not.toHaveBeenCalled();
      expect(
        mockedSendMessage.mock.calls.filter(
          (args) => args[0] === MessageType.Sign,
        ).length,
      ).toEqual(0);
    });

    /**
     * @target MultiSigHandler.initiateSign should sign with the simulated data
     * of the stored lock
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance and mock its native signer
     * - Call addTx with a test transaction, 2 required signs, boxes, and
     *   dataBoxes
     * - Set system time to 0
     * - Generate a commitment for coordinator 0 and accept a lock
     * - Call initiateSign with the locked commitments
     * @expected
     * - The hint bag given to the native signer should contain the simulated
     *   commitments and proofs of the lock for the absent guards
     */
    it('should sign with the simulated data of the stored lock', async () => {
      // - Generate a MultiSigHandler instance and mock its native signer
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[1],
        vi.fn(),
        testPubs,
      );
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(vi.fn());
      const nativeSign = TestUtils.mockNativeSigning(handler);
      // - Call addTx with a test transaction, 2 required signs, boxes, and
      //   dataBoxes
      await TestUtils.addTx(handler, reduced, 2, boxes, dataBoxes);

      // - Set system time to 0
      vi.setSystemTime(0);
      const { lock, coordinatorCommitment, myCommitment } =
        // - Generate a commitment for coordinator 0 and accept a lock
        await TestUtils.commitAndLock(handler, txId);
      // - Call initiateSign with the locked commitments
      await handler.initiateSign(
        '0',
        { txId, cmts: [coordinatorCommitment, myCommitment] },
        0,
      );

      expect(nativeSign).toHaveBeenCalledTimes(1);
      const bag = (
        nativeSign.mock.calls[0][1] as TransactionHintsBag
      ).to_json() as CommitmentJson;
      const absentPubs = testPubs.filter((pub, ind) => ![0, 1].includes(ind));
      const simulatedCommitments = bag.publicHints['0']
        .filter((hint) => hint.hint === 'cmtSimulated')
        .map((hint) => ({ pub: hint.pubkey.h, a: hint.a }));
      const simulatedProofs = bag.secretHints['0']
        .filter((hint) => hint.hint === 'proofSimulated')
        .map((hint) => ({ pub: hint.pubkey.h, proof: hint.proof }));
      // the order of hints in the bag is not significant
      expect(simulatedCommitments).toEqual(
        expect.arrayContaining(
          absentPubs.map((pub, k) => ({ pub, a: lock.simulated[k]['0'][0].a })),
        ),
      );
      expect(simulatedCommitments.length).toEqual(absentPubs.length);
      expect(simulatedProofs).toEqual(
        expect.arrayContaining(
          absentPubs.map((pub, k) => ({
            pub,
            proof: lock.simulatedProofs[k]['0'][0].proof,
          })),
        ),
      );
      expect(simulatedProofs.length).toEqual(absentPubs.length);
    });
  });

  /**
   * @target MultiSigHandler.cleanup should remove expired transactions
   * @dependencies MultiSigHandlerInstance
   * @scenario
   * - Generate a MultiSigHandler instance
   * - Call addTx with a test transaction, required signs, boxes, and dataBoxes
   * - Set system time to 10e6
   * - Call cleanup
   * - Call getQueuedTransaction with the transaction ID
   * @expected
   * - The returned transaction should have boxes length equal to 0
   */
  describe('cleanup', () => {
    it('should remove expired transactions', async () => {
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      vi.setSystemTime(0);
      await TestUtils.addTx(handler, reduced, requiredSings, boxes, dataBoxes);
      vi.setSystemTime(10e6);
      handler.cleanup();
      const { transaction } = await handler.getQueuedTransaction(
        reduced.unsigned_tx().id().to_str(),
      );
      expect(transaction.boxes.length).toEqual(0);
    });

    /**
     * @target MultiSigHandler.cleanup should not remove good transactions
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance
     * - Call addTx with a test transaction, required signs, boxes, and dataBoxes
     * - Set system time to 1e2
     * - Call cleanup
     * - Call getQueuedTransaction with the transaction ID
     * @expected
     * - The returned transaction should have boxes length equal to 1
     */
    it('should not remove good transactions', async () => {
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      vi.setSystemTime(0);
      await TestUtils.addTx(handler, reduced, requiredSings, boxes, dataBoxes);
      vi.setSystemTime(1e2);
      handler.cleanup();
      const { transaction } = await handler.getQueuedTransaction(
        reduced.unsigned_tx().id().to_str(),
      );
      expect(transaction.boxes.length).toEqual(1);
    });
  });

  describe('sign', () => {
    /**
     * @target MultiSigHandler.sign should successfully sign the transaction
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate MultiSigHandler instances for all test guards connected by a
     *   simulated sender
     * - Set system time to the end of the turn 0 start delay
     * - Call addTx on every handler with a test transaction, required signs,
     *   boxes, and dataBoxes
     * - Call sign on every handler with a test transaction, required signs,
     *   boxes, and dataBoxes
     * - Get the queued transaction of the turn guard
     * @expected
     * - The queued transaction of the turn guard should have coordinator
     *   property equal to -1
     */
    it('should successfully sign the transaction', async () => {
      // - Generate MultiSigHandler instances for all test guards connected by a
      //   simulated sender
      const simulatedSender = new SenderSimulated();
      const handlers = await Promise.all(
        testSecrets.map((secret) =>
          TestUtils.generateMultiSigHandlerInstance(
            secret,
            simulatedSender.simulatedSender,
            testPubs,
          ),
        ),
      );
      await simulatedSender.changeHandlers(handlers);

      // - Set system time to the end of the turn 0 start delay
      vi.setSystemTime(turnStartDelay);
      // - Call addTx on every handler with a test transaction, required signs,
      //   boxes, and dataBoxes
      await Promise.all(
        handlers.map((handler) => {
          return TestUtils.addTx(
            handler,
            reduced,
            requiredSings,
            boxes,
            dataBoxes,
          );
        }),
      );
      // - Call sign on every handler with a test transaction, required signs,
      //   boxes, and dataBoxes
      await Promise.all(
        handlers.map((handler) => {
          return handler.sign(reduced, requiredSings, boxes, dataBoxes);
        }),
      );

      // - Get the queued transaction of the turn guard
      const turnHandler = handlers[0];
      const { transaction } = await turnHandler.getQueuedTransaction(
        reduced.unsigned_tx().id().to_str(),
      );

      expect(transaction.coordinator).toEqual(-1);
    });

    /**
     * @target MultiSigHandler.sign should wait for the remaining start delay
     * of the turn and then start a round
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance
     * - Set system time to one second before the end of the turn 0 start delay
     * - Call sign with a test transaction, required signs, boxes, and dataBoxes
     * - Advance the time to just before the end of the start delay
     * - Advance the time to the end of the start delay
     * @expected
     * - sendMessage should not have been called before the end of the delay
     * - sendMessage should have been called once with GenerateCommitment
     * - The tx should have this guard as coordinator and a commitment secret
     */
    it('should wait for the remaining start delay of the turn and then start a round', async () => {
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      const mockedSendMessage = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(
        mockedSendMessage,
      );

      vi.useRealTimers();
      vi.useFakeTimers();
      vi.setSystemTime(turnStartDelay - 1000);
      handler.sign(reduced, requiredSings, boxes, dataBoxes);
      await vi.advanceTimersByTimeAsync(999);
      expect(mockedSendMessage).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      vi.useRealTimers();

      expect(mockedSendMessage).toHaveBeenCalledTimes(1);
      expect(mockedSendMessage.mock.calls[0][0]).toEqual(
        MessageType.GenerateCommitment,
      );
      const { transaction, release } = await handler.getQueuedTransaction(txId);
      release();
      expect(transaction.coordinator).toEqual(0);
      expect(transaction.secret).toBeDefined();
    });
  });

  describe('handleMyTurnForTx', () => {
    /**
     * @target MultiSigHandler.handleMyTurnForTx should start only one round
     * when called concurrently
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance with the tx in its queue
     * - Set system time to the end of its turn start delay
     * - Call handleMyTurnForTx twice concurrently
     * @expected
     * - A commitment should be generated once
     * - GenerateCommitment should be sent once
     */
    it('should start only one round when called concurrently', async () => {
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      const sendMessage = vi
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .spyOn(handler as any, 'sendMessage')
        .mockResolvedValue(undefined);
      await TestUtils.addTx(handler, reduced, requiredSings, boxes, dataBoxes);
      const generate = vi.spyOn(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (handler as any).getProver(),
        'generate_commitments_for_reduced_transaction',
      );

      vi.setSystemTime(turnStartDelay);
      await Promise.all([
        handler.handleMyTurnForTx(txId),
        handler.handleMyTurnForTx(txId),
      ]);

      expect(generate).toHaveBeenCalledTimes(1);
      expect(
        sendMessage.mock.calls.filter(
          (args) => args[0] === MessageType.GenerateCommitment,
        ).length,
      ).toEqual(1);
    });

    /**
     * @target MultiSigHandler.handleMyTurnForTx should start a round again
     * after starting it failed
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance
     * - Call addTx with a test transaction, required signs, boxes, and dataBoxes
     * - Mock commitment generation to fail once
     * - Set system time to the end of the turn 0 start delay
     * - Call handleMyTurnForTx twice
     * @expected
     * - The first call should throw
     * - sendMessage should have been called once with GenerateCommitment
     * - The tx should have this guard as coordinator and a commitment secret
     */
    it('should start a round again after starting it failed', async () => {
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      const mockedSendMessage = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(
        mockedSendMessage,
      );
      await TestUtils.addTx(handler, reduced, requiredSings, boxes, dataBoxes);
      vi.spyOn(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (handler as any).getProver(),
        'generate_commitments_for_reduced_transaction',
      ).mockImplementationOnce(() => {
        throw new Error('generation failed');
      });

      vi.setSystemTime(turnStartDelay);
      await expect(handler.handleMyTurnForTx(txId)).rejects.toThrow(
        'generation failed',
      );
      await handler.handleMyTurnForTx(txId);

      expect(
        mockedSendMessage.mock.calls.filter(
          (args) => args[0] === MessageType.GenerateCommitment,
        ).length,
      ).toEqual(1);
      const { transaction, release } = await handler.getQueuedTransaction(txId);
      release();
      expect(transaction.coordinator).toEqual(0);
      expect(transaction.secret).toBeDefined();
    });
  });

  /**
   * @target MultiSigHandler.handleMyTurn should do nothing if it is not his turn
   * @dependencies MultiSigHandlerInstance
   * @scenario
   * - Generate a MultiSigHandler instance
   * - Call addTx with a test transaction, required signs, boxes, and dataBoxes
   * - Set system time to turnTime
   * - Call handleMyTurn
   * @expected
   * - sendMessage should not have been called
   */
  describe('handleMyTurn', () => {
    it('should do nothing if it is not his turn', async () => {
      const sender = vi.fn();
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        sender,
        testPubs,
      );
      await TestUtils.addTx(handler, reduced, requiredSings, boxes, dataBoxes);
      vi.setSystemTime(turnTime);
      await handler.handleMyTurn();
      expect(sender).not.toHaveBeenCalled();
    });

    /**
     * @target MultiSigHandler.handleMyTurn should ask for commitments from all peers
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance
     * - Call addTx with a test transaction, required signs, boxes, and dataBoxes
     * - Set system time to the end of the turn 0 start delay
     * - Call handleMyTurn
     * @expected
     * - sendMessage should have been called with a 'generateCommitment' message
     */
    it('should ask for commitments from all peers', async () => {
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      await TestUtils.addTx(handler, reduced, requiredSings, boxes, dataBoxes);
      vi.setSystemTime(turnStartDelay);
      const sender = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(sender);
      await handler.handleMyTurn();
      const currentTurnId = await handler.getCurrentTurnId();
      expect(sender).toHaveBeenLastCalledWith(
        'generateCommitment',
        { txId: reduced.unsigned_tx().id().to_str() },
        [...testPubs].reverse().filter((pk) => pk !== currentTurnId),
        // message timestamp in seconds
        turnStartDelay / 1000,
      );
    });

    /**
     * @target MultiSigHandler.handleMyTurn should ask for commitments from all peers if turn changes
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance
     * - Call addTx with a test transaction, required signs, boxes, and dataBoxes
     * - Set system time to turnTime
     * - Call handleMyTurn
     * - Set system time to the end of the turn 0 start delay
     * - Call handleMyTurn again
     * @expected
     * - sendMessage should have been called with a 'generateCommitment' message after the turn changes
     */
    it('should ask for commitments from all peers if turn changes', async () => {
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      await TestUtils.addTx(handler, reduced, requiredSings, boxes, dataBoxes);
      vi.setSystemTime(turnTime);
      const sender = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(sender);
      await handler.handleMyTurn();
      expect(sender).not.toHaveBeenCalled();

      vi.setSystemTime(turnStartDelay);
      await handler.handleMyTurn();
      const currentTurnId = await handler.getCurrentTurnId();

      expect(sender).toHaveBeenLastCalledWith(
        'generateCommitment',
        { txId: reduced.unsigned_tx().id().to_str() },
        [...testPubs].reverse().filter((pk) => pk !== currentTurnId),
        // message timestamp in seconds
        turnStartDelay / 1000,
      );
    });

    /**
     * @target MultiSigHandler.handleMyTurn should continue with other
     * transactions when one of them fails
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance with two txs in its queue
     * - Mock commitment generation to fail once
     * - Set system time to the end of the turn 0 start delay
     * - Call handleMyTurn
     * @expected
     * - sendMessage should have been called with GenerateCommitment only for
     *   the second tx
     */
    it('should continue with other transactions when one of them fails', async () => {
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      const mockedSendMessage = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(
        mockedSendMessage,
      );
      await TestUtils.addTx(handler, reduced, requiredSings, boxes, dataBoxes);
      const otherTxId = 'otherTx';
      const other = await handler.getQueuedTransaction(otherTxId);
      other.transaction.tx = reduced;
      other.transaction.boxes = boxes;
      other.transaction.requiredSigner = requiredSings;
      other.release();
      vi.spyOn(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (handler as any).getProver(),
        'generate_commitments_for_reduced_transaction',
      ).mockImplementationOnce(() => {
        throw new Error('generation failed');
      });

      vi.setSystemTime(turnStartDelay);
      await handler.handleMyTurn();

      expect(
        mockedSendMessage.mock.calls
          .filter((args) => args[0] === MessageType.GenerateCommitment)
          .map((args) => (args[1] as GenerateCommitmentPayload).txId),
      ).toEqual([otherTxId]);
    });

    /**
     * @target MultiSigHandler.handleMyTurn should wait for the remaining
     * start delay of the turn and then start a round
     * @dependencies MultiSigHandlerInstance
     * @scenario
     * - Generate a MultiSigHandler instance
     * - Call addTx with a test transaction, required signs, boxes, and dataBoxes
     * - Set system time to one second before the end of the turn 0 start delay
     * - Call handleMyTurn
     * - Advance the time to just before the end of the start delay
     * - Advance the time to the end of the start delay
     * @expected
     * - sendMessage should not have been called before the end of the delay
     * - sendMessage should have been called once with GenerateCommitment
     * - The tx should have this guard as coordinator and a commitment secret
     */
    it('should wait for the remaining start delay of the turn and then start a round', async () => {
      const handler = await TestUtils.generateMultiSigHandlerInstance(
        testSecrets[0],
        vi.fn(),
        testPubs,
      );
      const mockedSendMessage = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(handler as any, 'sendMessage').mockImplementation(
        mockedSendMessage,
      );
      await TestUtils.addTx(handler, reduced, requiredSings, boxes, dataBoxes);

      vi.useRealTimers();
      vi.useFakeTimers();
      vi.setSystemTime(turnStartDelay - 1000);
      const handling = handler.handleMyTurn();
      await vi.advanceTimersByTimeAsync(999);
      expect(mockedSendMessage).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      await handling;
      vi.useRealTimers();

      expect(mockedSendMessage).toHaveBeenCalledTimes(1);
      expect(mockedSendMessage.mock.calls[0][0]).toEqual(
        MessageType.GenerateCommitment,
      );
      const { transaction, release } = await handler.getQueuedTransaction(txId);
      release();
      expect(transaction.coordinator).toEqual(0);
      expect(transaction.secret).toBeDefined();
    });
  });
});
