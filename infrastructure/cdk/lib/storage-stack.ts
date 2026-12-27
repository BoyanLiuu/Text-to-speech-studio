import { RemovalPolicy, Stack, type StackProps } from "aws-cdk-lib";
import {
  BlockPublicAccess,
  Bucket,
  BucketEncryption,
  HttpMethods,
  ObjectOwnership,
} from "aws-cdk-lib/aws-s3";
import type { Construct } from "constructs";

/**
 * Where generated audio and marks live, once they are not on a filesystem.
 *
 * Everything here is a property §4 and §10 state in words, expressed where it can
 * be checked: Gate 2 reviews a template, and a template is the only place
 * "no public access" is a fact rather than an intention.
 *
 * **No bucket name.** S3 names are globally unique, and the usual way to get one
 * is to append the account id — which this project forbids hardcoding, and which
 * cannot be looked up without `cdk synth` contacting AWS. CloudFormation
 * generates `{stackName}-{logicalId}-{random}`, so the stack name carries the
 * project prefix and uniqueness comes for free.
 *
 * **No CDN**, deliberately, and it is not an omission to be filled in later:
 * §4 says "no CDN", because every object here is somebody's private recording
 * served through a signed URL with a fifteen-minute life. A cache in front of
 * that is a cache of private audio keyed by a URL that was meant to expire.
 */
export type StorageStackProps = StackProps & {
  /**
   * The one browser origin allowed to read assets.
   *
   * Required, with no default. See `requiredContext` — a placeholder origin in a
   * reviewed template is worse than a synth that refuses, because it looks
   * considered.
   */
  readonly webOrigin: string;
};

export class StorageStack extends Stack {
  public readonly assets: Bucket;

  constructor(scope: Construct, id: string, props: StorageStackProps) {
    super(scope, id, props);

    this.assets = new Bucket(this, "Assets", {
      // §4: "No public access, SSE-S3, HTTPS".
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,

      // ACLs disabled entirely. Bucket policies are the only grant mechanism,
      // which is what makes "no public access" checkable in one place rather
      // than per object.
      objectOwnership: ObjectOwnership.BUCKET_OWNER_ENFORCED,

      /**
       * RETAIN, and this is a judgement rather than a default.
       *
       * These objects are the product: a destroyed stack taking somebody's
       * recordings with it is unrecoverable, and the quota accounting in the
       * database would then describe bytes that no longer exist. Deleting them
       * is a deliberate act, not a side effect of `cdk destroy`.
       */
      removalPolicy: RemovalPolicy.RETAIN,

      /**
       * Versioning off.
       *
       * Tempting as a safety net and wrong here: an audio asset is immutable
       * once written — a new recording is a new key — so there are no versions
       * to keep, and a delete that leaves a delete marker would hold the bytes
       * the storage quota has just been told are released. §4 releases quota
       * only once removal is confirmed; versioning would make that confirmation
       * a lie.
       */
      versioned: false,

      /**
       * CORS for the reader, which fetches marks with `fetch` and audio through
       * a media element.
       *
       * GET and HEAD only — nothing in the browser writes to this bucket; the
       * worker does, with credentials, server-side.
       *
       * The origin comes from `props` and has no default: §10 asks for
       * "restricted CORS", and a bucket that answers any origin is one whose
       * signed URLs can be read from wherever they leak to. It was
       * `https://localhost` with a comment promising M09 would fix it, which is
       * how a wrong value reaches a deploy — it reads as considered.
       */
      cors: [
        {
          allowedMethods: [HttpMethods.GET, HttpMethods.HEAD],
          allowedOrigins: [props.webOrigin],
          allowedHeaders: ["Range"],
          exposedHeaders: ["Content-Range", "Accept-Ranges", "Content-Length"],
          maxAge: 300,
        },
      ],
    });
  }
}
