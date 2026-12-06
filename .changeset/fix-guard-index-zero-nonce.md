---
'@rosen-bridge/detection': patch
'tss-api': patch
---

- Fix `GuardDetection.addNonce` treating guard index `0` as falsy and registering the nonce for every guard instead of targeting guard `0` only.
- Validate peer `shareID` values in `tss-api` ECDSA and EdDSA sign `Init` (rejecting non-decimal, zero, or negative values and returning HTTP 400 instead of passing `nil` or a negative magnitude to `tss.NewPartyID`).
