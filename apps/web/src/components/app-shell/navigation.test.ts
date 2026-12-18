import { describe, expect, it } from "vitest";
import { PRIMARY_NAV, isNavItemActive } from "./navigation";

describe("isNavItemActive", () => {
  it("does not keep Home active on the other sections", () => {
    // The original bug was `pathname.startsWith(href)` applied uniformly while
    // the dashboard was `/app` and every page hung beneath it, so Home stayed
    // highlighted everywhere and the sidebar stopped saying where you were.
    // Flattening the routes removed the nesting, and this holds the behaviour
    // in place for whatever shape comes next.
    expect(isNavItemActive("/home", "/home")).toBe(true);
    expect(isNavItemActive("/home", "/library")).toBe(false);
    expect(isNavItemActive("/home", "/jobs")).toBe(false);
  });

  it("keeps a section active on its own nested routes", () => {
    // The inverse bug: exact matching everywhere, so a nested route clears the
    // section highlight even though that is where the user still is.
    expect(isNavItemActive("/library", "/library")).toBe(true);
    expect(isNavItemActive("/documents", "/documents/doc_1/edit")).toBe(true);
  });

  it("keeps Library active while a document is open", () => {
    // Documents live at `/documents/...`, not under `/library`, so
    // prefix matching alone highlights nothing at all on a document page — the
    // sidebar goes blank in the middle of a flow that started in the library.
    expect(isNavItemActive("/library", "/documents/doc_1")).toBe(true);
    expect(isNavItemActive("/library", "/documents/doc_1/edit")).toBe(true);
    // Still scoped: a document does not also activate Jobs or Home.
    expect(isNavItemActive("/jobs", "/documents/doc_1")).toBe(false);
    expect(isNavItemActive("/home", "/documents/doc_1")).toBe(false);
  });

  it("stops the prefix at a segment boundary", () => {
    // The bug: `startsWith` with no boundary, so a future `/newsletter`
    // highlights "New reading" and `/jobsomething` highlights "Jobs". Both
    // look like a routing problem rather than a string problem.
    expect(isNavItemActive("/new", "/newsletter")).toBe(false);
    expect(isNavItemActive("/jobs", "/jobsomething")).toBe(false);
    expect(isNavItemActive("/new", "/new")).toBe(true);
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
    // the app with no way back, since the public pages carry no shell. This
    // used to assert a `/app` prefix; flattening the routes removed the prefix,
    // so the invariant is now stated as what it always meant — none of these is
    // one of the three public routes.
    const PUBLIC = ["/", "/demo", "/sign-in"];
    PRIMARY_NAV.forEach((item) => {
      expect(PUBLIC).not.toContain(item.href);
      expect(item.href.startsWith("/")).toBe(true);
    });
  });
});
