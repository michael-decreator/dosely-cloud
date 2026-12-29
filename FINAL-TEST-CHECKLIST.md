# One final staging acceptance test — Dosely Cloud
Record PASS/FAIL for each, with screenshots excluding all keys and private data. Local tests cannot replace this checklist.

- [ ] Test-all script passes on your Mac.
- [ ] Hosted website opens over HTTPS, Dosely favicon, mobile/tablet layout and dropdowns are usable; no local backend running.
- [ ] Owner signs in; public pharmacy signup is absent. A random uninvited account cannot access any business data, including direct API requests.
- [ ] Owner creates two invitations. One Manager, one Staff. Each receives a branded email, completes verification and activates with the original invitation code. Invalid, used-by-another-user and expired codes cannot create a membership.
- [ ] Reset password through newest emailed link, sign in with new password. Old password fails. Owner confirmation is required for sensitive employee/settings/backup changes.
- [ ] View all owner analytics; Staff cannot open owner-only permissions, expenses or financial reports even via direct API; suspend a staff account and verify their open session loses access.
- [ ] Create categories and products, variants, pricing, expiry, low-stock threshold and supplier; check quantity corrections and alerts for expired, due within 14 days, finished and refunded items.
- [ ] Search products by partial name, SKU and variant; verify keyboard selection. No scanner section. Add item and change quantity.
- [ ] Cash and noncash checkout; change appears for cash only. Complete sale without calculator; confirmed receipt print dialog opens and physical printer prints.
- [ ] Two devices try to sell the last unit. Exactly one sale commits; stock never goes negative. Simulate disconnection during checkout; reconnect and retry SAME request, check one receipt and one deduction.
- [ ] View sales history, product names and quantities; print again. Record a refund with verified stock return; stock increases exactly once. Refund-only does not increase stock; totals adjust. Verify staff restrictions and refund alert.
- [ ] Create supplier, record amount spent once, restock using supplier. Expense totals, reconciliation, daily/financial reports agree with actual transactions.
- [ ] Check dashboard graphs and report filters; no fictitious data. Sales, refunds, expense and net result arithmetic reconcile.
- [ ] Owner queues test email; actual inbox receives correct pharmacy/Dosely branding. Enable daily 23:30 and weekly 23:30 Sunday. For rapid test temporarily choose a cutoff a few minutes ahead, close both computers, and confirm delivery; restore actual schedule after testing. Verify only one report per cutoff and correct totals; no email history page.
- [ ] Download encrypted backup and CSV; wrong passphrase fails verification, correct passphrase succeeds. Check scheduled private backup and encryption key recovery. Restore to isolated empty matching staging, reconcile stock/sales, confirm nonempty target refused.
- [ ] Confirm pages still work with local service stopped and Mac turned off (on a second internet-connected device); test actual network interruption separately.
- [ ] Check provider quotas/billing and error logs; no secrets in browser bundles, GitHub or public storage; review real operational readiness before live data.
