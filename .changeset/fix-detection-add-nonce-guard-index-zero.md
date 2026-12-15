---
'@rosen-bridge/detection': patch
---

Fix `GuardDetection.addNonce` treating guard index `0` as falsy and registering the nonce for every guard instead of targeting guard `0` only
