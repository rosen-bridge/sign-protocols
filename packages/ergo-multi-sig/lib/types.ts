import * as wasm from 'ergo-lib-wasm-nodejs';

import { AbstractLogger } from '@rosen-bridge/abstract-logger';
import { GuardDetection } from '@rosen-bridge/detection';
import { EncryptionHandler } from '@rosen-bridge/encryption';

import { MultiSigUtils } from './multiSigUtils';

interface Signer {
  id?: string;
  pub: string;
}

interface SingleCommitmentJson {
  hint: string;
  pubkey: {
    op: string;
    h: string;
  };
  type: string;
  a: string;
  secret?: string;
  position: string;
}

interface SingleProofJson {
  hint: string;
  pubkey: {
    op: string;
    h: string;
  };
  challenge: string;
  proof: string;
  position: string;
}

interface CommitmentJson {
  secretHints: { [index: string]: Array<SingleProofJson> };
  publicHints: { [index: string]: Array<SingleCommitmentJson> };
}

interface TxQueued {
  tx?: wasm.ReducedTransaction;
  boxes: Array<wasm.ErgoBox>;
  dataBoxes: Array<wasm.ErgoBox>;
  secret?: wasm.TransactionHintsBag;
  simulatedBag?: wasm.TransactionHintsBag;
  signs: Record<string, PublishedProof>;
  // full commitments: own from generation, others once revealed
  commitments: Record<string, PublishedCommitment>;
  // coordinator only: commitment hashes and positions, before the reveal
  commitmentHashes: Record<
    string,
    { hash: string; positions: PublishedPositions }
  >;
  ownCommitmentHash?: string;
  // the lock fixing the signer set and simulated proofs of the current nonce
  // generation (sent by the coordinator, stored by peers)
  lock?: LockPayload;
  resolve?: (value: wasm.Transaction | PromiseLike<wasm.Transaction>) => void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  reject?: (reason?: any) => void;
  createTime: number;
  requiredSigner: number;
  coordinator: number;
}

interface SingleCommitment {
  a: string;
  position: string;
}

interface SingleProof {
  proof: string;
  position: string;
}

interface PublishedCommitment {
  [index: string]: Array<SingleCommitment>;
}

interface PublishedProof {
  [index: string]: Array<SingleProof>;
}

interface PublishedPositions {
  [index: string]: Array<string>;
}

interface CommitmentHashPayload {
  txId: string;
  commitmentHash: string;
  positions: PublishedPositions;
}

interface LockPayload {
  txId: string;
  committedInds: Array<number>;
  commitmentHashes: Array<string>;
  simulated: Array<PublishedCommitment>;
  simulatedProofs: Array<PublishedProof>;
}

interface RevealPayload {
  txId: string;
  commitment: PublishedCommitment;
}

interface InitiateSignPayload {
  txId: string;
  cmts: Array<PublishedCommitment>;
}

interface SignPayload {
  proof: PublishedProof;
  txId: string;
}

interface SignedTxPayload {
  txBytes: string;
}

interface GenerateCommitmentPayload {
  txId: string;
}

export enum MessageType {
  GenerateCommitment = 'generateCommitment',
  CommitmentHash = 'commitmentHash',
  Lock = 'lock',
  Reveal = 'reveal',
  InitiateSign = 'initiateSign',
  Sign = 'sign',
  SignedTx = 'signedTx',
}

interface ErgoMultiSigConfig {
  logger?: AbstractLogger;
  multiSigUtilsInstance: MultiSigUtils;
  messageEnc: EncryptionHandler;
  secretHex: string;
  txSignTimeout: number;
  turnTime?: number;
  turnStartDelay?: number;
  submit: (msg: string, peers: Array<string>) => unknown;
  guardDetection: GuardDetection;
  commGuardsPk: Array<string>;
  ergoGuardPks?: Array<string>;
}

export {
  TxQueued,
  CommitmentHashPayload,
  LockPayload,
  RevealPayload,
  PublishedPositions,
  SignPayload,
  Signer,
  CommitmentJson,
  PublishedCommitment,
  SingleCommitment,
  ErgoMultiSigConfig,
  InitiateSignPayload,
  SingleProof,
  PublishedProof,
  SignedTxPayload,
  GenerateCommitmentPayload,
};
