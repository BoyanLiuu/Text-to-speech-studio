import { describe, expect, it } from "vitest";
import { PRIMARY_NAV, isNavItemActive } from "./navigation";

describe("isNavItemActive", () => {
  it("does not keep Home active on nested routes", () => {
    // The bug: `pathname.startsWith(href)` applied uniformly, so `/app` matches
    // `/app/library` and Home stays highlighted on every single page. The user
    // then has no indication of where they are, which is the one job the
    // sidebar's active state has.
    expect(isNavItemActive("/app", "/app")).toBe(true);
    expect(isNavItemActive("/app", "/app/library")).toBe(false);
    expect(isNavItemActive("/app", "/app/jobs")).toBe(false);
  });

  it("keeps a section active on its own nested routes", () => {
    // The inverse bug: exact matching everywhere, so a nested route clears the
    // section highlight even though that is where the user still is.
    expect(isNavItemActive("/app/library", "/app/library")).toBe(true);
    expect(isNavItemActive("/app/documents", "/app/documents/doc_1/edit")).toBe(
      true,
    );
  });

  it("keeps Library active while a document is open", () => {
    // Documents live at `/app/documents/...`, not under `/app/library`, so
    // prefix matching alone highlights nothing at all on a document page — the
    // sidebar goes blank in the middle of a flow that started in the library.
    expect(isNavItemActive("/app/library", "/app/documents/doc_1")).toBe(true);
    expect(isNavItemActive("/app/library", "/app/documents/doc_1/edit")).toBe(
      true,
    );
    // Still scoped: a document does not also activate Jobs or Home.
    expect(isNavItemActive("/app/jobs", "/app/documents/doc_1")).toBe(false);
    expect(isNavItemActive("/app", "/app/documents/doc_1")).toBe(false);
  });

  it("stops the prefix at a segment boundary", () => {
    // The bug: `startsWith` with no boundary, so a future `/app/newsletter`
    // highlights "New reading" and `/app/jobsomething` highlights "Jobs". Both
    // look like a routing problem rather than a string problem.
    expect(isNavItemActive("/app/new", "/app/newsletter")).toBe(false);
    expect(isNavItemActive("/app/jobs", "/app/jobsomething")).toBe(false);
    expect(isNavItemActive("/app/new", "/app/new")).toBe(true);
  });
});

describe("PRIMARY_NAV", () => {
  it("has no duplicate destinations", () => {
    // Two entries pointing at one route means two of them light up together.
    const hrefs = PRIMARY_NAV.map((item) => item.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  it("stays inside the workspace", () => {
    // A public route in the workspace nav would take a signed-in user out of
    // the app with no way back, since the public pages carry no shell.
    PRIMARY_NAV.forEach((item) => {
      expect(item.href.startsWith("/app")).toBe(true);
    });
  });
});
