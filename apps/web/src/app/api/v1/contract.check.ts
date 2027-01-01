import { prisma } from "@readalong/server/database";
import {
  apiErrorSchema,
  createDocumentResponseSchema,
  createGenerationResponseSchema,
  deletionResultSchema,
  documentDetailSchema,
  documentLibrarySchema,
  documentSummarySchema,
  estimateResponseSchema,
  homeSummarySchema,
  jobListSchema,
  jobSummarySchema,
  readerBundleSchema,
  sessionSchema,
  usageDetailSchema,
  usageSummarySchema,
  voiceCatalogSchema,
  type JobSummary,
} from "@readalong/shared/contracts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GET as audioVersionReader } from "./audio-versions/[id]/reader/route";
import { DELETE as audioVersionDelete } from "./audio-versions/[id]/route";
import {
  DELETE as documentDelete,
  GET as documentDetail,
  PATCH as documentPatch,
} from "./documents/[id]/route";
import {
  GET as documentLibrary,
  POST as documentCreate,
} from "./documents/route";
import { POST as generationEstimate } from "./generations/estimate/route";
import { POST as generationCreate } from "./generations/route";
import { GET as homeSummary } from "./home/route";
import { POST as jobRetry } from "./jobs/[id]/retry/route";
import { GET as jobList } from "./jobs/route";
import { GET as session } from "./session/route";
import { GET as usageDetail } from "./usage/detail/route";
import { GET as usageSummary } from "./usage/route";
import { GET as voiceCatalog } from "./voices/route";

/**
 * Every route against the schema its caller actually parses with.
 *
 * ### Why this exists, specifically
 *
 * M05 produced three bugs of one shape, and review caught all three — no test
 * did:
 *
 *  - `PATCH /documents/:id` answered a partial summary it invented, while
 *    `document-detail.tsx` parses the response with `documentSummarySchema`.
 *  - `POST /jobs/:id/retry` answered the generation envelope, while
 *    `jobs-view.tsx` parses it with `jobSummarySchema`. It failed *silently*:
 *    `onSuccess` never ran and the error branch only catches `ApiRequestError`.
 *  - `DELETE /audio-versions/:id` ignored `?confirm=true`, which both call sites
 *    send as the second half of a two-phase delete.
 *
 * Each is the same class: **the real response, measured against what the client
 * asked for.** `apiOk` already parses every body on the way out, so a route is
 * self-consistent by construction — and all three of those routes were. What
 * nothing checked was whether the schema a route chose is the schema its caller
 * uses. That correspondence is what this file pins, and it is pinned by
 * importing the client's schema here rather than the route's.
 *
 * The schemas below are therefore not "the obvious ones". Each was read off the
 * `apiGet`/`apiPost`/`apiPatch`/`apiDelete` call site that consumes it, and
 * changing one here without changing the UI is the mistake this is built to
 * catch.
 *
 * ### The other things every endpoint is asked
 *
 * **It refuses an anonymous caller.** One assertion per route, which is the
 * cheapest available answer to "did somebody add a route and forget
 * `authorized`" — a question no amount of testing the handler body can answer.
 *
 * **It answers `cache-control: no-store`.** §8 requires it of every private
 * body. A route that hand-rolls `Response.json` instead of calling `apiOk` is
 * correct in shape and wrong in a way only this header shows.
 *
 * **A signed-in stranger reaches none of it.** The anonymous sweep is not this
 * test and cannot stand in for it: it never reaches a query, so it passes
 * unchanged with every `where: { ownerId }` deleted. Authorization here is two
 * halves — `authorized` says who is calling, the owner filter says what they may
 * reach — and only a request from a real, allowlisted account that owns nothing
 * can tell them apart. Denial, not permission: a test proving the owner can read
 * their own library proves nothing about the filter.
 *
 * ### What it does not cover
 *
 * The mock. These call the real handlers directly; the mock's side of the same
 * contract is covered by 287 Playwright specs that drive the UI against it.
 * Running one assertion table against both would need MSW's `setupServer` and a
 * second identity story, and would check the mock parses its own output — which
 * it already does, in the handler.
 */

const OWNER = "user_check_contract_check";
const STRANGER = `${OWNER}_stranger`;
const VOICE = "Joanna";
const LANGUAGE = "en-US";

/** Next's second argument for a dynamic segment. */
const params = (id: string) => ({ params: Promise.resolve({ id }) });

/**
 * Who the next request is from, read by the mocked `clerkSubject`.
 *
 * Identity used to travel on an `x-mock-identity` header, so a request *was* its
 * own identity and these builders only had to set a field. Clerk's subject
 * arrives through `auth()` instead, which is module state from a route's point of
 * view — so it is module state here too, set by the builders and read by the
 * mock below.
 *
 * Mocking `clerkSubject` rather than `auth()` is deliberate: it is one small
 * module with one job, so the thing being stubbed is "who is signed in" and not
 * Clerk's entire server surface.
 */
let subject: string | null = null;

vi.mock("@/lib/http/clerk-subject", () => ({
  clerkSubject: () => Promise.resolve(subject),
  // Stubbed too, or the mock is missing an export the module has and every file
  // importing it fails to load. These fixtures create their own rows, so nothing
  // here reaches the create path this would feed.
  clerkProfile: () => Promise.resolve({ displayName: null, email: null }),
}));

/**
 * `identity` is three things, which is two more than a boolean.
 *
 * `true` is the owner, `false` is nobody, and a string is that subject — the
 * stranger cases need the third. Written as statements rather than the nested
 * ternary it started as: `a === false ? null : a === true ? OWNER : a` is correct
 * and takes a second read to confirm, which is the wrong trade in the file whose
 * job is to be obviously right about who is calling.
 */
const subjectFor = (identity: boolean | string): string | null => {
  if (identity === false) return null;
  if (identity === true) return OWNER;
  return identity;
};

const get = (url: string, identity: boolean | string = true) => {
  subject = subjectFor(identity);
  return new Request(`http://localhost${url}`);
};

const send = (
  method: string,
  url: string,
  body?: unknown,
  identity: boolean | string = true,
) => {
  subject = subjectFor(identity);
  return new Request(`http://localhost${url}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
};

type Fixture = {
  documentId: string;
  /** A document the destructive cases may consume. */
  disposableDocumentId: string;
  versionId: string;
  /** A job with one FAILED stage, so a retry is admissible. */
  job: JobSummary;
};

let fixture: Fixture;

const makeDocument = async (title: string, text: string) => {
  const response = await documentCreate(
    send("POST", "/api/v1/documents", { title, text }),
    undefined,
  );
  const created = createDocumentResponseSchema.parse(await response.json());
  return created.document.id;
};

beforeAll(async () => {
  await prisma.user.upsert({
    where: { clerkUserId: OWNER },
    update: { allowlisted: true },
    create: { clerkUserId: OWNER, allowlisted: true },
  });
  // Allowlisted, which is the whole point of them: a stranger refused at the
  // allowlist gate would answer 403 without a query ever running, and prove
  // nothing about the owner filter the ownership tests are aimed at.
  await prisma.user.upsert({
    where: { clerkUserId: STRANGER },
    update: { allowlisted: true },
    create: { clerkUserId: STRANGER, allowlisted: true },
  });

  const documentId = await makeDocument(
    "Contract",
    "The words this contract check reads back.",
  );
  const disposableDocumentId = await makeDocument(
    "Disposable",
    "A document the destructive cases are allowed to consume.",
  );

  // Through the real route, so the job and its stages are made the way
  // admission makes them rather than by hand.
  const accepted = createGenerationResponseSchema.parse(
    await (
      await generationCreate(
        send("POST", "/api/v1/generations", { documentId, voiceId: VOICE }),
        undefined,
      )
    ).json(),
  );
  if (accepted.job === null) throw new Error("fixture generation not accepted");

  // One confirmed failure, which is the only state a retry may start from
  // (§3). The rest of the job is left as admission wrote it.
  await prisma.generationStage.updateMany({
    where: { jobId: accepted.job.id, type: "AUDIO" },
    data: { state: "FAILED", diagnosticCode: "FIXTURE" },
  });
  await prisma.generationStage.updateMany({
    where: { jobId: accepted.job.id, type: "MARKS" },
    data: { state: "SUCCEEDED" },
  });

  // A recording to read and to delete. Written directly: nothing synthesizes
  // before M06, so there is no route that produces one.
  const snapshot = await prisma.contentSnapshot.findFirstOrThrow({
    where: { documentId },
  });
  const version = await prisma.audioVersion.create({
    data: {
      documentId,
      snapshotId: snapshot.id,
      capability: "FULL",
      voiceId: VOICE,
      languageCode: LANGUAGE,
      sizeBytes: 2_048,
    },
  });

  fixture = {
    documentId,
    disposableDocumentId,
    versionId: version.id,
    job: accepted.job,
  };
});

afterAll(async () => {
  await prisma.user.deleteMany({
    where: { clerkUserId: { in: [OWNER, STRANGER] } },
  });
  await prisma.$disconnect();
});

/**
 * One row per client call site: the request it sends and the schema it parses.
 *
 * `call` is a thunk so the table can be declared before `beforeAll` has run.
 */
type Case = {
  readonly name: string;
  /**
   * The request its client sends, built once.
   *
   * `identity` decides whether the mock-identity header goes on it, so the
   * authorized and anonymous runs cannot drift into asking for different things
   * — which they had: an earlier version wrote each request twice, and the two
   * copies of `DELETE /documents/:id` already pointed at different documents.
   */
  readonly call: (identity: boolean) => Promise<Response>;
  readonly schema: { parse: (value: unknown) => unknown };
  /** Pinned, not assumed: a create answers 201 and `api-client` reads both. */
  readonly status?: number;
  /** `/session` answers `null` to a caller with no session rather than 401. */
  readonly publicToAnonymous?: true;
};

const CASES: readonly Case[] = [
  {
    // hooks/use-session.ts — apiGetNullable(sessionSchema)
    name: "GET /session",
    // Not wrapped in `authorized`, and takes no arguments at all now: it reads
    // the subject and nothing from the request, because "nobody is signed in" is
    // a successful answer here rather than a refusal. `get` is still called for
    // its side effect — it is what sets the subject.
    call: (identity) => {
      get("/api/v1/session", identity);
      return session();
    },
    schema: sessionSchema,
    publicToAnonymous: true,
  },
  {
    // features/home/home-dashboard.tsx — apiGet(homeSummarySchema)
    name: "GET /home",
    call: (identity) => homeSummary(get("/api/v1/home", identity), undefined),
    schema: homeSummarySchema,
  },
  {
    // features/library/library-view.tsx — apiGet(documentLibrarySchema)
    name: "GET /documents",
    call: (identity) =>
      documentLibrary(
        get(
          "/api/v1/documents?sort=updated&direction=desc&limit=20&offset=0",
          identity,
        ),
        undefined,
      ),
    schema: documentLibrarySchema,
  },
  {
    // features/editor/document-editor.tsx — apiPost(createDocumentResponseSchema)
    name: "POST /documents",
    call: (identity) =>
      documentCreate(
        send(
          "POST",
          "/api/v1/documents",
          {
            title: "Created by the contract check",
            text: "Enough words to pass validation, written once.",
          },
          identity,
        ),
        undefined,
      ),
    schema: createDocumentResponseSchema,
    status: 201,
  },
  {
    // features/document/document-detail.tsx — apiGet(documentDetailSchema)
    name: "GET /documents/:id",
    call: (identity) =>
      documentDetail(
        get(`/api/v1/documents/${fixture.documentId}`, identity),
        params(fixture.documentId),
      ),
    schema: documentDetailSchema,
  },
  {
    // features/document/document-detail.tsx — apiPatch(documentSummarySchema).
    // The first of the three bugs: this answered a partial shape of its own.
    name: "PATCH /documents/:id",
    call: (identity) =>
      documentPatch(
        send(
          "PATCH",
          `/api/v1/documents/${fixture.documentId}`,
          { favorite: true },
          identity,
        ),
        params(fixture.documentId),
      ),
    schema: documentSummarySchema,
  },
  {
    // features/editor/document-text-editor.tsx — apiPatch(documentSummarySchema).
    // The same route and the same schema as above, listed separately because it
    // is a different *field*: `text` runs the body through `admitDraft` and
    // recomputes the hash, where `favorite` writes one column. A response shape
    // that held for the cheap field is no evidence about this one.
    //
    // **The disposable document, not the main one.** Written against
    // `fixture.documentId` first, which broke `POST /generations` further down:
    // that case expects 200, a cache hit, and a cache hit means the document's
    // text still hashes to the snapshot its recording was made from. Changing
    // the text made it 202. The coupling was already there and this found it —
    // the fix is to edit the document the destructive cases own.
    name: "PATCH /documents/:id (text)",
    call: (identity) =>
      documentPatch(
        send(
          "PATCH",
          `/api/v1/documents/${fixture.disposableDocumentId}`,
          { text: "Replacement words for the contract check." },
          identity,
        ),
        params(fixture.disposableDocumentId),
      ),
    schema: documentSummarySchema,
  },
  {
    // features/voice/catalog-query.ts — apiGet(voiceCatalogSchema)
    name: "GET /voices",
    call: (identity) =>
      voiceCatalog(get("/api/v1/voices", identity), undefined),
    schema: voiceCatalogSchema,
  },
  {
    // features/voice/voice-panel.tsx — apiPost(estimateResponseSchema)
    name: "POST /generations/estimate",
    call: (identity) =>
      generationEstimate(
        send(
          "POST",
          "/api/v1/generations/estimate",
          { text: "A sentence to price.", voiceId: VOICE },
          identity,
        ),
        undefined,
      ),
    schema: estimateResponseSchema,
  },
  {
    // features/document/generate-panel.tsx and features/editor/document-editor.tsx
    // — apiPost(createGenerationResponseSchema). A repeat of the fixture's own
    // request, so this exercises the replay or duplicate path; the envelope is
    // the same either way, which is the point of it being one schema.
    name: "POST /generations",
    call: (identity) =>
      generationCreate(
        send(
          "POST",
          "/api/v1/generations",
          { documentId: fixture.documentId, voiceId: VOICE },
          identity,
        ),
        undefined,
      ),
    schema: createGenerationResponseSchema,
  },
  {
    // features/jobs/jobs-view.tsx — apiGet(jobListSchema)
    name: "GET /jobs",
    call: (identity) =>
      jobList(get("/api/v1/jobs?limit=50", identity), undefined),
    schema: jobListSchema,
  },
  {
    // features/jobs/jobs-view.tsx — apiPost(jobSummarySchema). The second bug:
    // this answered the generation envelope, and failed silently in the UI.
    name: "POST /jobs/:id/retry",
    call: (identity) =>
      jobRetry(
        send(
          "POST",
          `/api/v1/jobs/${fixture.job.id}/retry`,
          { stage: "AUDIO" },
          identity,
        ),
        params(fixture.job.id),
      ),
    schema: jobSummarySchema,
  },
  {
    // Embedded in the dashboard rather than fetched on its own, and still the
    // figure admission spends against.
    name: "GET /usage",
    call: (identity) => usageSummary(get("/api/v1/usage", identity), undefined),
    schema: usageSummarySchema,
  },
  {
    // features/usage/usage-view.tsx — apiGet(usageDetailSchema)
    name: "GET /usage/detail",
    call: (identity) =>
      usageDetail(get("/api/v1/usage/detail", identity), undefined),
    schema: usageDetailSchema,
  },
  {
    // features/reader/reader-view.tsx — apiGet(readerBundleSchema)
    name: "GET /audio-versions/:id/reader",
    call: (identity) =>
      audioVersionReader(
        get(`/api/v1/audio-versions/${fixture.versionId}/reader`, identity),
        params(fixture.versionId),
      ),
    schema: readerBundleSchema,
  },
  {
    // features/usage/usage-view.tsx and document-detail.tsx — apiDelete(
    // deletionResultSchema). Only the mark phase here; the confirm has its own
    // test below, because the pair is a protocol rather than a shape.
    name: "DELETE /audio-versions/:id",
    call: (identity) =>
      audioVersionDelete(
        send(
          "DELETE",
          `/api/v1/audio-versions/${fixture.versionId}`,
          undefined,
          identity,
        ),
        params(fixture.versionId),
      ),
    schema: deletionResultSchema,
  },
  {
    // features/document/document-detail.tsx — apiDelete(deletionResultSchema)
    name: "DELETE /documents/:id",
    call: (identity) =>
      documentDelete(
        send(
          "DELETE",
          `/api/v1/documents/${fixture.disposableDocumentId}`,
          undefined,
          identity,
        ),
        params(fixture.disposableDocumentId),
      ),
    schema: deletionResultSchema,
  },
];

describe("every route answers the shape its client parses", () => {
  for (const entry of CASES) {
    it(entry.name, async () => {
      const response = await entry.call(true);

      expect(
        response.status,
        `${entry.name} refused: ${await response.clone().text()}`,
      ).toBe(entry.status ?? 200);

      // The assertion. `parse` throws on a mismatch, with the path.
      entry.schema.parse(await response.json());

      // §8: no intermediary may keep a copy of an identity-scoped body.
      expect(response.headers.get("cache-control")).toBe("no-store");
    });
  }
});

describe("every route refuses a caller with no session", () => {
  for (const entry of CASES) {
    it(entry.name, async () => {
      const response = await entry.call(false);

      if (entry.publicToAnonymous === true) {
        // "Nobody is signed in" is a successful answer here, and `null` is what
        // `apiGetNullable` is for.
        expect(response.status).toBe(200);
        expect(await response.json()).toBeNull();
        return;
      }

      expect(response.status).toBe(401);
      const body = apiErrorSchema.parse(await response.json());
      expect(body.error.code).toBe("UNAUTHENTICATED");
    });
  }
});

/**
 * The denial that actually tests the owner filter.
 *
 * The anonymous sweep above catches a route that forgot `authorized` and
 * nothing else: it never reaches a query, so it passes just as well with every
 * `where: { ownerId }` deleted. This one is a **signed-in, allowlisted stranger**
 * asking for another account's document, recording and job by id — the only
 * shape of request that can tell the two halves of authorization apart.
 *
 * NOT_FOUND rather than 403 throughout, deliberately: "that exists but is not
 * yours" confirms an id, and the id is the only thing a caller would need in
 * order to ask about it again.
 *
 * **What it takes to fail, measured.** Deleting the owner filter from
 * `findDocumentSummary` alone does not fail this — `/documents/:id` makes four
 * owner-scoped reads in parallel and answers NOT_FOUND if any comes back empty,
 * so the remaining three still refuse and nothing leaks. Deleting a second one
 * fails it on the response status. That is defence in depth behaving as
 * intended rather than a hole in the test, and it is written down because the
 * alternative is reading the pass as proof of something stronger than it is.
 */
describe("a signed-in stranger reaches none of it", () => {
  // The subject is set, not sent: see the note on `subject` above.
  const asStranger = (url: string) => {
    subject = STRANGER;
    return new Request(`http://localhost${url}`);
  };

  it("cannot read the document", async () => {
    const response = await documentDetail(
      asStranger(`/api/v1/documents/${fixture.documentId}`),
      params(fixture.documentId),
    );
    expect(response.status).toBe(404);
  });

  it("cannot read the recording", async () => {
    const response = await audioVersionReader(
      asStranger(`/api/v1/audio-versions/${fixture.versionId}/reader`),
      params(fixture.versionId),
    );
    expect(response.status).toBe(404);
  });

  it("cannot retry the job", async () => {
    const response = await jobRetry(
      send(
        "POST",
        `/api/v1/jobs/${fixture.job.id}/retry`,
        { stage: "AUDIO" },
        STRANGER,
      ),
      params(fixture.job.id),
    );
    expect(response.status).toBe(404);
  });

  it("sees none of it in their own library", async () => {
    const library = documentLibrarySchema.parse(
      await (
        await documentLibrary(asStranger("/api/v1/documents"), undefined)
      ).json(),
    );
    expect(library.items.some((item) => item.id === fixture.documentId)).toBe(
      false,
    );
  });
});

/**
 * The third bug, which is a protocol rather than a shape.
 *
 * Both call sites issue DELETE twice — once to mark, once with `?confirm=true` —
 * because §4 releases the quota only when removal is confirmed. A handler that
 * removes on the first call answers 404 to the second, `apiDelete` throws, and
 * the page reports a failure for a delete that fully succeeded. The shape test
 * above cannot see it: both responses parse.
 */
describe("deleting a recording takes the two phases its callers send", () => {
  it("marks first and removes only on confirm", async () => {
    const snapshot = await prisma.contentSnapshot.findFirstOrThrow({
      where: { documentId: fixture.documentId },
    });
    const version = await prisma.audioVersion.create({
      data: {
        documentId: fixture.documentId,
        snapshotId: snapshot.id,
        capability: "FULL",
        voiceId: VOICE,
        languageCode: LANGUAGE,
        sizeBytes: 512,
      },
    });

    const marked = deletionResultSchema.parse(
      await (
        await audioVersionDelete(
          send("DELETE", `/api/v1/audio-versions/${version.id}`),
          params(version.id),
        )
      ).json(),
    );
    expect(marked.state).not.toBe("REMOVED");
    // Still there, and §4 keeps it listed and unusable until removal is
    // confirmed — the row is what the usage page counts.
    await expect(
      prisma.audioVersion.findUnique({ where: { id: version.id } }),
    ).resolves.not.toBeNull();

    const confirmed = deletionResultSchema.parse(
      await (
        await audioVersionDelete(
          send("DELETE", `/api/v1/audio-versions/${version.id}?confirm=true`),
          params(version.id),
        )
      ).json(),
    );
    expect(confirmed.state).toBe("REMOVED");
    await expect(
      prisma.audioVersion.findUnique({ where: { id: version.id } }),
    ).resolves.toBeNull();
  });
});
