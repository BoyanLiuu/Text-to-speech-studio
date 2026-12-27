/**
 * What every resource in this product is called, and why it is prefixed.
 *
 * One AWS account will hold several projects, so the project name goes in front
 * of everything. Prefix rather than suffix for reasons that are operational:
 * resources sort together in console lists, and IAM can scope by wildcard —
 * `arn:aws:sqs:*:*:readalong-studio-*` — which a suffix cannot express.
 *
 * `readalong-studio` is not a new identifier. ARCHITECTURE.md §11 already
 * specifies the cost-allocation tag `Project=readalong-studio`, and a second
 * name would be one more thing to keep in step. The repository directory is
 * `text-to-speech-studio` after a rename; that is a directory, and the product's
 * identifier is the one the design document gives.
 */
export const PROJECT = "readalong-studio";

/** Stack names, which CDK also uses to derive physical names it generates. */
export const stackName = (part: string): string => `ReadalongStudio-${part}`;

/**
 * A physical name, for the resources that need one spelled out.
 *
 * Most do not. CloudFormation generates `{stackName}-{logicalId}-{random}` when
 * no name is given, which already carries the prefix — so naming a resource by
 * hand is for the cases where generation is wrong, not the default.
 *
 * Deliberately **not** used for the asset bucket. S3 names are globally unique,
 * and the usual fix is to append the account id — which this project may not do:
 * a hardcoded account id is forbidden, and looking one up makes `cdk synth`
 * contact AWS, which is the one thing M07 must not do. Letting CloudFormation
 * generate it gives uniqueness and the prefix at once.
 */
export const resourceName = (part: string): string => `${PROJECT}-${part}`;

/**
 * The tags §11 requires on everything.
 *
 * Naming splits resources in a console; only tags split a **bill**. Cost
 * allocation needs `Project` activated as a cost-allocation tag in the payer
 * account before it groups anything — activation is a console action nothing
 * here can do, and until it happens the account's spend cannot be attributed per
 * project however the resources are named.
 */
export const projectTags = (environment: string): Record<string, string> => ({
  Project: PROJECT,
  Environment: environment,
  ManagedBy: "cdk",
});

/**
 * A value that must be supplied at synth time, with no default.
 *
 * For inputs where a placeholder would be *wrong* rather than merely incomplete.
 * The browser origin allowed to read assets was `https://localhost` with a
 * comment promising M09 would fix it — and a template Gate 2 approves containing
 * a localhost CORS rule is a value that survives into a deploy precisely because
 * the comment made it look considered.
 *
 * A required context value makes the alternative loud: `cdk synth` fails and says
 * what to pass. That is also the honest shape of the thing — it IS a deploy-time
 * input, and Gate 2 reviewing "the upcoming deployment diff" needs the inputs to
 * be visible rather than baked in.
 */
export const requiredContext = (
  node: { tryGetContext: (key: string) => unknown },
  key: string,
  purpose: string,
): string => {
  const value = node.tryGetContext(key);
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(
      `Missing required context "${key}" (${purpose}).\n` +
        `Pass it at synth time:  cdk synth --all -c ${key}=<value>\n` +
        `It has no default on purpose: a placeholder here would be deployed.`,
    );
  }
  return value;
};
