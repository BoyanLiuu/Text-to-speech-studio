#!/usr/bin/env node
import { App, Tags } from "aws-cdk-lib";
import { CostStack } from "../lib/cost-stack.ts";
import { IamStack } from "../lib/iam-stack.ts";
import { projectTags, requiredContext, stackName } from "../lib/naming.ts";
import { ProcessingStack } from "../lib/processing-stack.ts";
import { StorageStack } from "../lib/storage-stack.ts";

/**
 * The app, and everything about it that keeps `cdk synth` offline.
 *
 * **No `env`.** An environment-agnostic stack synthesises without contacting
 * AWS; pinning `{ account, region }` makes CDK resolve availability zones and
 * similar against that account, which needs credentials. The account is supplied
 * at deploy time, after Gate 2, and never from this file — a hardcoded account id
 * is forbidden here.
 *
 * **No `fromLookup`, anywhere.** `Vpc.fromLookup`, `HostedZone.fromLookup`, AMI
 * lookups: each contacts AWS during synth and writes the answer to
 * `cdk.context.json`. That file appearing is the evidence something reached out,
 * which is why the test asserts it stays absent rather than trusting this
 * comment.
 *
 * **No Docker bundling**, which means no `NodejsFunction` yet. Lambda arrives at
 * M09 with handlers that exist; a function with a placeholder handler asserts
 * nothing true, and bundling one can require Docker, which is not installed on
 * the development machine.
 */
const app = new App();

/**
 * One environment name, from context, defaulting to `dev`.
 *
 * `cdk synth -c environment=prod` is the whole mechanism. It changes tags, not
 * resource identities — the stack names carry the project prefix and nothing
 * here is per-environment yet, because nothing is deployed and a second
 * environment before the first is speculation.
 */
const environment = (app.node.tryGetContext("environment") as string) ?? "dev";

const storage = new StorageStack(app, stackName("Storage"), {
  description: "Private asset storage for generated audio and marks.",
  webOrigin: requiredContext(
    app.node,
    "webOrigin",
    "the one browser origin allowed to read assets",
  ),
});

const processing = new ProcessingStack(app, stackName("Processing"), {
  description: "Generation queue and its dead-letter queue.",
});

new IamStack(app, stackName("Iam"), {
  description: "Per-component permissions. The web runtime has no Polly.",
  assets: storage.assets,
  generation: processing.generation,
});

/**
 * The cost alerts (F003), which belong to the account rather than to the app.
 *
 * Deployed to `us-east-1`: Budgets and Cost Explorer are global services. The
 * region is given at deploy time rather than pinned here, because pinning `env`
 * is what makes synth contact AWS.
 */
new CostStack(app, stackName("Cost"), {
  description: "Budget, zero-spend tripwire and cost anomaly alerts.",
  alertEmail: requiredContext(
    app.node,
    "alertEmail",
    "the address budget and anomaly alerts are sent to",
  ),
});

// Applied to the app, so every resource in every stack carries them. Naming
// splits resources in a console; only tags split a bill.
for (const [key, value] of Object.entries(projectTags(environment))) {
  Tags.of(app).add(key, value);
}
