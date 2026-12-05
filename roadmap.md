# Tasks
- [x] Add Bangkok Timestamp month filtering and shared history selection across inventory views.
- [x] Archive calculated PO and INV sheet rows durably in Supabase and support scheduled synchronization.
- [x] Verify month boundaries, retention and monthly page navigation with tests and the live app.
- [x] Analyze VAT-inclusive invoice prices and preserve evidence for review.
- [x] Offer ranked generic-name choices and editable OCR/matching fields.
- [x] Correct KPI reads of calculated PO cells and actual order lines.
- [x] Update LINE summary and item details; test the requested rules.
- [x] Replace app logo with the neon-green บิน / flying-bird design.
- [x] Move Settings after Dashboard while preserving other menu positions.
- [x] Use equal LINE carousel bubble sizes, regression-test, and send one test notification (LINE accepted the single push).
- [x] Final verification: typecheck + 14 tests pass; LINE test push with new card format accepted (sent: true).
- [x] Verify the OpenRouter secret and replace its retired free model with supported low-cost Gemini 3.1 Flash Lite.
- [x] Pass all 23 regression tests and scan a test bill through the live web app using automatic Lovable AI fallback.
- [ ] Verify OCR billed directly through OpenRouter — blocked by the provider's 402 insufficient-credits response; its catalog currently has no free vision models.
- [ ] Make the dashboard refresh control explicitly refresh Google Sheets and report the result.
- [x] Recheck OpenRouter authentication and configured model availability; record the prior OCR credit failure.
- [ ] Read the latest INV sheet rows on every monthly data view and group them by Timestamp.
- [ ] Prefer current INV rows over stale archived/app copies and avoid duplicates when a timestamp moves months.
- [ ] Add a shared refresh action to all monthly views and verify the end-to-end page behavior.

## Current request
- [ ] Display app dates and month labels in Buddhist Era consistently.
- [ ] Read and show the actual PO summary from Google Sheets columns AA–AD on the dashboard.
- [ ] Show only Lovable AI service configuration in AI status; do not invent credit/token balances that the app cannot access.
