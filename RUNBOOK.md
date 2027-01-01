# Runbook

**Status: written, never run.** Nothing is deployed to AWS. Every AWS step below
describes resources that do not exist yet, and the whole document is unverified
until it has been followed once against a real account — which is the point at
which it stops being a guess. See `decisions.md`, F006.

**What this is for.** Stopping money, in order of urgency. Read §1 first; it is
the only part that matters when something is actively wrong.

---

## 1. Something is costing money — stop it

**Do this before diagnosing anything.** A budget email is already up to a day old
when it arrives, so the question "is it still spending" is answered by stopping
it, not by reading graphs.

```sql
UPDATE text_to_speech_studio.runtime_controls
   SET generation_enabled = FALSE WHERE id = 'singleton';
```

That refuses every new generation, at admission and again immediately before the
provider call. If the cost is delivery rather than synthesis — egress, not
Polly — also:

```sql
UPDATE text_to_speech_studio.runtime_controls
   SET delivery_enabled = FALSE WHERE id = 'singleton';
```

**What these do not do.** Neither revokes. A provider call already made will be
billed; a signed URL already issued stays valid until it expires (fifteen
minutes). They stop new commitments, which is all a switch can honestly do.

**Reads fail closed**, so if you cannot reach the database at all, nothing new is
generated or delivered. Deleting the row has the same effect as turning both off.

**Then stop the worker**, which is what actually calls the provider:

**Which command depends on where the worker is**, and both exist:

```bash
# A local worker process — development, and anything run by hand.
pkill -f scripts/worker.ts
```

```bash
# The deployed worker: a Lambda driven by SQS. Disabling the event source
# mapping stops it taking new messages. The function is not deleted and the
# queue keeps them, so re-enabling resumes rather than loses work.
aws lambda list-event-source-mappings \
  --function-name readalong-studio-generation-worker
aws lambda update-event-source-mapping --uuid <uuid> --no-enabled

# And the scheduled sweep, which otherwise puts a message back on the queue
# within a minute. Disabling the mapping alone leaves it nudging a worker that
# cannot take the message — harmless, and it makes the logs read as though
# something is still trying.
aws events disable-rule --name readalong-studio-generation-sweep
```

**`pkill` does nothing to the deployed worker**, which is the mistake this
section exists to prevent: it exits zero having killed nothing, and reads as
success.

**Neither stops an invocation already running.** A provider call in flight will
finish and be billed. The kill switch above is what prevents the _next_ one, and
is why it comes first.

Confirm it stopped: `/jobs` shows nothing running, and the worker's terminal is
gone.

---

## 2. A budget or anomaly email arrived

The alerts, as configured in F003:

| Alert                                   | Means                                                                            |
| --------------------------------------- | -------------------------------------------------------------------------------- |
| Zero-spend tripwire, $0.01              | The account has been charged **anything**. Before M10 this should never fire     |
| Monthly budget, 50% / 80% / 100% of $10 | Cumulative spend this month                                                      |
| Forecasted 100%                         | AWS projects the month will exceed $10                                           |
| Cost anomaly                            | Spend changed _shape_ — e.g. a $3 day in an account that normally spends pennies |

**Work it in this order.**

1. **Stop generation** (§1). Reversible in one statement; a day of unchecked spend
   is not.
2. **Read the app's own figure** — `/usage` shows reserved and consumed
   microdollars and the ledger shows every event. If the app thinks it has spent
   roughly what AWS is charging for, the cost is understood and the question is
   only whether it was intended.
3. **If the app's figure does not explain it**, the cost is something the
   application does not model: S3 egress, bootstrap artifacts, a retry loop, a
   resource left running in another region. Cost Explorer grouped by service
   answers this; the anomaly email usually names the service already.
4. **Re-enable deliberately**, not by default. Set `generation_enabled = TRUE`
   only once you can say what the charge was.

---

## 3. Before enabling paid synthesis (M10)

One-time, and all of it before the first Polly call.

- [ ] Budget and zero-spend tripwire deployed, and the **email subscription
      confirmed** — an unconfirmed subscription is a budget that notifies nobody.
- [ ] **The worker's two secret variables set by hand**: `DATABASE_URL` and
      `ASSET_URL_SECRET`. They are deliberately absent from the template, so the
      function deploys successfully and then throws at import until they exist —
      a CloudWatch error, not a deploy failure. `ASSET_BUCKET` and `ASSET_ROOT`
      come from the stack; `AWS_REGION` comes from Lambda.
- [ ] Cost anomaly monitor live.
- [ ] `webRuntime` policy attached, and `pnpm --filter @readalong/cdk test` green
      — it asserts **no Polly anywhere** in that document, negatively, across the
      whole policy.
- [ ] Both kill switches tested **off and on again**, against the deployed
      environment rather than locally.
- [ ] The app's `$4/month` cap and 1 GiB storage quota confirmed as the values you
      intend, in `packages/shared/src/limits`.
- [ ] A number written down for what you expect the first month to cost, so §4
      has something to compare against.

---

## 4. Monthly cost verification

**The one comparison worth making:** the real Polly charge against the app's own
microdollar estimate. `limits/index.ts` says outright that its rate is "a planning
rate, not a quoted price", and M10 is the first opportunity to find out how wrong
it is. Record both figures each month until they agree.

If the app's estimate is low, the $4 cap is not protecting what you think it is —
the cap is enforced against the estimate, not against the bill.

**How often, honestly:** when an email arrives, plus once in the first week of
M10 and once at its first month end. A weekly ritual nobody keeps is worse than an
honest trigger-based check, and the alerts exist precisely so that nothing
depends on remembering.

---

## 5. What none of this can do

- **The alerts are late.** Budgets evaluates about three times a day over cost
  data that itself lags up to a day. Twenty-four hours of runaway spend can
  precede the first email.
- **A budget is a notification, not a cap.** Nothing here prevents a charge.
- **The application is the brake** — its quotas, per-user and global concurrency
  limits, append-only usage ledger and the two kill switches. That is why they
  were built before any of this and tested against a real database.

---

## 6. A second project

Deferred. F001 records that the multi-project shape — one account with cost
allocation tags, an AWS Organization with an account per project, or standalone
accounts — is deliberately undecided until a second project is ready to deploy.
Revisit it then, not now, and note that moving this account into an Organization
later is an "invite existing account" flow rather than a migration.
