// Regression tests for bugs found in the November 2026 bug hunt. Each test pins the fixed behavior.
import { strict as assert } from "node:assert";
import request from "supertest";
import app from "../src/app.js";
import { DB } from "../src/database/index.js";
import { ApiMessages, FILE_SIZE_LIMITS } from "@pagser/common";
import { createUser, login } from "./helpers/auth.js";
import {
  makeAttachFile,
  makeComment,
  makeDraftPage,
  makePublishedPage,
  makeCollection,
} from "./helpers/factories/index.js";
import { timeSince } from "../src/lib/util.js";

describe("Regressions", () => {
  describe("attachments", () => {
    it("an owner of page B can't delete page A's attach file through page B", async () => {
      const a = await createUser();
      const b = await createUser();
      const pa = await makePublishedPage({ userId: a.id, type: "public", url: "rg-a1" });
      const pb = await makePublishedPage({ userId: b.id, type: "public", url: "rg-b1" });
      const f = await makeAttachFile({ pageId: pa.id, name: "secret.pdf" });

      const res = await request(app)
        .delete(`/api/pages/${pb.id}/attach-files/${f.id}`)
        .set("authorization", b.token);
      assert.equal(res.status, 404);
      assert.ok(await DB.find("SELECT id FROM attach_files WHERE id = $1", [f.id]));
    });

    it("draft attachments can't be listed or downloaded by others", async () => {
      const a = await createUser();
      const b = await createUser();
      const d = await makeDraftPage({ userId: a.id });
      await makeAttachFile({ pageId: d.id, name: "draft.pdf" });

      const list = await request(app).get(`/api/pages/${d.id}/attach-files`).set("authorization", b.token);
      assert.equal(list.status, 403);
      const dl = await request(app).get(`/api/pages/${d.id}/attach-files/draft.pdf`);
      assert.equal(dl.status, 404);
    });

    it("private-page attachments need the page URL (?u=) unless you're the owner", async () => {
      const a = await createUser();
      const p = await makePublishedPage({ userId: a.id, type: "private", url: "rg-priv" });
      await makeAttachFile({ pageId: p.id, name: "notes.txt" });

      assert.equal((await request(app).get(`/api/pages/${p.id}/attach-files/notes.txt`)).status, 404);
      assert.equal((await request(app).get(`/api/pages/${p.id}/attach-files/notes.txt?u=wrong`)).status, 404);
      assert.equal((await request(app).get(`/api/pages/${p.id}/attach-files/notes.txt?u=rg-priv`)).status, 200);
      assert.equal(
        (await request(app).get(`/api/pages/${p.id}/attach-files/notes.txt`).set("authorization", a.token)).status,
        200,
      );
    });

    it("an oversized upload is rejected with 400 and the server keeps running", async () => {
      const a = await createUser();
      const p = await makePublishedPage({ userId: a.id, type: "public", url: "rg-big" });
      const tooBig = Buffer.alloc(FILE_SIZE_LIMITS.ATTACH_FILE + 1024 * 1024);

      // The server answers 400 as soon as the limit is crossed; depending on timing the client
      // either reads that response or sees the socket close while it's still sending (EPIPE).
      try {
        const res = await request(app)
          .post(`/api/pages/${p.id}/attach-files?filename=big.bin`)
          .set("authorization", a.token)
          .set("Content-Type", "application/octet-stream")
          .send(tooBig);
        assert.equal(res.status, 400);
      } catch (e: any) {
        assert.ok(["EPIPE", "ECONNRESET"].includes(e?.code), `unexpected error: ${e}`);
      }

      // still alive and serving
      const again = await request(app).get(`/api/public-pages/rg-big`);
      assert.equal(again.status, 200);
      const rows = await DB.findMany("SELECT id FROM attach_files WHERE page_id = $1", [p.id]);
      assert.equal(rows.length, 0);
    });

    it("file names with slashes are rejected", async () => {
      const a = await createUser();
      const p = await makePublishedPage({ userId: a.id, type: "public", url: "rg-slash" });
      const res = await request(app)
        .post(`/api/pages/${p.id}/attach-files?filename=${encodeURIComponent("a/b.txt")}`)
        .set("authorization", a.token)
        .set("Content-Type", "application/octet-stream")
        .send(Buffer.from("x"));
      assert.equal(res.status, 400);
    });
  });

  describe("comments and ratings", () => {
    it("comments are rejected when the page has them disabled", async () => {
      const a = await createUser();
      const b = await createUser();
      const p = await makePublishedPage({
        userId: a.id, type: "public", url: "rg-nocomment",
        overrides: { comments_disabled: true } as any,
      });
      const res = await request(app).post(`/api/comment/${p.id}`).set("authorization", b.token).send({ text: "hi" });
      assert.equal(res.status, 403);
      assert.equal(res.body.message, ApiMessages.COMMENTS_DISABLED);
    });

    it("can't comment on a draft page", async () => {
      const a = await createUser();
      const b = await createUser();
      const d = await makeDraftPage({ userId: a.id });
      const res = await request(app).post(`/api/comment/${d.id}`).set("authorization", b.token).send({ text: "hi" });
      assert.equal(res.status, 404);
    });

    it("a reply must point at a comment on the same page", async () => {
      const a = await createUser();
      const p1 = await makePublishedPage({ userId: a.id, type: "public", url: "rg-c1" });
      const p2 = await makePublishedPage({ userId: a.id, type: "public", url: "rg-c2" });
      const c = await makeComment({ pageId: p1.id, userId: a.id, text: "on page one" } as any);

      const res = await request(app)
        .post(`/api/comment/${p2.id}`)
        .set("authorization", a.token)
        .send({ text: "reply", inReplyTo: String(c.id) });
      assert.equal(res.status, 400);
    });

    it("ratings are rejected when the page has them disabled", async () => {
      const a = await createUser();
      const b = await createUser();
      const p = await makePublishedPage({
        userId: a.id, type: "public", url: "rg-norate",
        overrides: { ratings_disabled: true } as any,
      });
      const res = await request(app).patch(`/api/rate/page/${p.id}`).set("authorization", b.token).send({ rate: "like" });
      assert.equal(res.status, 403);
    });

    it("concurrent likes leave a single rating row", async () => {
      const a = await createUser();
      const b = await createUser();
      const p = await makePublishedPage({ userId: a.id, type: "public", url: "rg-race" });
      await Promise.all(
        Array.from({ length: 8 }, () =>
          request(app).patch(`/api/rate/page/${p.id}`).set("authorization", b.token).send({ rate: "like" }),
        ),
      );
      const row = await DB.find<{ c: string }>(
        "SELECT COUNT(*) c FROM ratings WHERE page_id = $1 AND user_id = $2",
        [p.id, b.id],
      );
      assert.ok(Number(row!.c) <= 1, `rows=${row!.c}`);
    });

    it("portion=0 or junk returns the first page of comments instead of a 500", async () => {
      const a = await createUser();
      const p = await makePublishedPage({ userId: a.id, type: "public", url: "rg-portion" });
      for (const portion of ["0", "-3", "abc"]) {
        const r = await request(app).get(`/api/comments/${p.id}?portion=${portion}`);
        assert.equal(r.status, 200, `portion=${portion}`);
      }
    });
  });

  describe("anonymous pages", () => {
    it("the API doesn't reveal the author to other people", async () => {
      const a = await createUser();
      await makePublishedPage({
        userId: a.id, type: "public", url: "rg-anon",
        overrides: { anonymously: true } as any,
      });
      const res = await request(app).get(`/api/public-pages/rg-anon`);
      assert.equal(res.status, 200);
      assert.equal(res.body.page.author.username, "");
      assert.equal(res.body.page.author.name, "Anonymous");
      assert.ok(!JSON.stringify(res.body).includes(a.username));
    });

    it("the owner still sees their own name", async () => {
      const a = await createUser();
      await makePublishedPage({
        userId: a.id, type: "public", url: "rg-anon-owner",
        overrides: { anonymously: true } as any,
      });
      const res = await request(app).get(`/api/public-pages/rg-anon-owner`).set("authorization", a.token);
      assert.equal(res.body.page.author.username, a.username);
    });

    it("anonymous pages aren't listed on the author's public profile", async () => {
      const a = await createUser();
      await makePublishedPage({
        userId: a.id, type: "public", url: "rg-anon2",
        overrides: { anonymously: true } as any,
      });
      const res = await request(app).get(`/api/users/${a.username}/pages`);
      assert.ok(!res.body.pages.some((p: any) => p.url === "rg-anon2"));
    });
  });

  describe("stored XSS in server-rendered pages", () => {
    it("tag names are escaped on /public-pages/:url", async () => {
      const a = await createUser();
      const d = await makeDraftPage({
        userId: a.id,
        type: "public",
        overrides: {
          title: "Escaping tags page title",
          brief_description: "A brief description that is comfortably long enough.",
          targets: "Readers of the test suite, mostly.",
          body: "<p>body</p>",
        } as any,
      });
      const payload = "<img src=x onerror=alert(1)>";
      const r1 = await request(app)
        .patch(`/api/new-page/final-step/${d.id}`)
        .set("authorization", a.token)
        .send({ page: { type: "public", tags: [payload, "two", "three", "four", "five"], anonymously: false,
          comments_disabled: false, ratings_disabled: false, links_disabled: false } });
      assert.equal(r1.status, 200);
      const r2 = await request(app).post(`/api/new-page/${d.id}`).set("authorization", a.token);
      assert.equal(r2.status, 200);

      const html = await request(app).get(`/public-pages/${r2.body.url}`);
      assert.ok(!html.text.includes(payload), "raw payload must not appear");
      assert.ok(html.text.includes("&lt;img src=x onerror=alert(1)&gt;"));
    });

    it("profile links can't break out of href or use javascript:", async () => {
      const a = await createUser();
      const breakout = await request(app)
        .patch(`/api/profile`)
        .set("authorization", a.token)
        .send({ name: "Test User", links: { website: `x" onmouseover="alert(1)` } });
      assert.equal(breakout.status, 400);
      const js = await request(app)
        .patch(`/api/profile`)
        .set("authorization", a.token)
        .send({ name: "Test User", links: { website: "javascript:alert(1)" } });
      assert.equal(js.status, 400);

      // values already in the database (from before the fix) are escaped/dropped at render time
      await DB.update("users", { links_website: `javascript:alert(1)`, links_twitter: `"><script>x</script>` }, "id = $3", [a.id]);
      const html = await request(app).get(`/users/${a.username}`);
      assert.ok(!html.text.includes("javascript:alert"));
      assert.ok(!html.text.includes("<script>x</script>"));
    });

    it("a website without a scheme gets https:// added", async () => {
      const a = await createUser();
      const r = await request(app)
        .patch(`/api/profile`)
        .set("authorization", a.token)
        .send({ name: "Test User", links: { website: "example.com" } });
      assert.equal(r.status, 200);
      assert.equal(r.body.user.links.website, "https://example.com");
    });
  });

  describe("collections", () => {
    it("can't add someone else's private page or a draft by id", async () => {
      const a = await createUser();
      const b = await createUser();
      const secret = await makePublishedPage({ userId: a.id, type: "private", url: "rg-secret", title: "Secret title" });
      const draft = await makeDraftPage({ userId: a.id });
      const c = await makeCollection({ userId: b.id });

      for (const pageId of [secret.id, draft.id]) {
        const res = await request(app)
          .post(`/api/collection/add-remove/${c.id}/${pageId}`)
          .set("authorization", b.token);
        assert.equal(res.status, 403);
      }
    });

    it("existing entries for drafts or others' private pages are hidden", async () => {
      const a = await createUser();
      const b = await createUser();
      const secret = await makePublishedPage({ userId: a.id, type: "private", url: "rg-secret2", title: "Secret" });
      const pub = await makePublishedPage({ userId: a.id, type: "public", url: "rg-public2" });
      const c = await makeCollection({ userId: b.id });
      await DB.insert("collection_pages", { collection_id: c.id, page_id: secret.id });
      await DB.insert("collection_pages", { collection_id: c.id, page_id: pub.id });

      const res = await request(app).get(`/api/collection/${c.id}`).set("authorization", b.token);
      assert.deepEqual(res.body.pages.map((p: any) => p.url), ["rg-public2"]);
    });

    it("can still add your own private page", async () => {
      const a = await createUser();
      const mine = await makePublishedPage({ userId: a.id, type: "private", url: "rg-mine" });
      const c = await makeCollection({ userId: a.id });
      const res = await request(app).post(`/api/collection/add-remove/${c.id}/${mine.id}`).set("authorization", a.token);
      assert.equal(res.status, 200);
    });
  });

  describe("accounts", () => {
    it("a password reset link works once, and signs out existing sessions", async () => {
      const a = await createUser();
      await request(app).post("/api/forgot-password").send({ email: a.email });
      const token = (await DB.find<{ token_code: string }>("SELECT token_code FROM users WHERE id = $1", [a.id]))!.token_code;

      const r1 = await request(app).patch("/api/reset-password").send({ user_id: a.id, token, password: "Bb2bbbbbb" });
      assert.equal(r1.status, 200);
      const r2 = await request(app).patch("/api/reset-password").send({ user_id: a.id, token, password: "Cc3ccccccc" });
      assert.equal(r2.status, 400);

      const old = await request(app).get("/api/profile").set("authorization", a.token);
      assert.equal(old.status, 401);
      assert.ok(await login(a.email, "Bb2bbbbbb"));
    });

    it("usernames are unique regardless of case", async () => {
      await createUser({ username: "CaseUser1" });
      const res = await request(app).post("/api/username-availability").send({ username: "caseuser1" });
      assert.equal(res.status, 422);
    });

    it("usernames that collide with app routes are refused", async () => {
      const res = await request(app).post("/api/username-availability").send({ username: "collection" });
      assert.equal(res.status, 422);
    });

    it("updating the profile without a name is a 400, not a 500", async () => {
      const a = await createUser();
      const r = await request(app).patch(`/api/profile`).set("authorization", a.token).send({ headline: "only headline" });
      assert.equal(r.status, 400);
    });
  });

  describe("timeSince", () => {
    const ago = (s: number) => timeSince(new Date(Date.now() - s * 1000));
    it("uses singular units and switches at exactly one unit", () => {
      assert.equal(ago(30), "Just now");
      assert.equal(ago(90), "1 minute ago");
      assert.equal(ago(150), "2 minutes ago");
      assert.equal(ago(90 * 60), "1 hour ago");
      assert.equal(ago(36 * 3600), "1 day ago");
    });
  });
});
