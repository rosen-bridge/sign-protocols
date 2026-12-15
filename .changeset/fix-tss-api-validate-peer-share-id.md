---
'tss-api': patch
---

Validate peer `shareID` values in `tss-api` ECDSA and EdDSA sign `Init`, rejecting non-decimal, zero, or negative values with HTTP 400 (`wrong share id`) instead of passing `nil` or a negative magnitude to `tss.NewPartyID`
