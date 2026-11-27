import { strict as assert } from "node:assert";
import request from "supertest";
import app from "../src/app.js";
import { DB } from "../src/database/index.js";
import { API } from "@pagser/common";
import { PAGE_STATUS, PAGE_TYPE } from "../src/database/types.js";
import { createUser } from "./helpers/auth.js";
import { makeDraftPage, makeTag, makePublishedPage } from "./helpers/factories/index.js";

// Contents that satisfy the publish rules for either page type
const complete = {
  brief_description: "A brief description that is comfortably long enough.",
  targets: "Readers of the test suite, mostly.",
  body: "<p>Some body content.</p>",
};
const addTags = async (pageId: number | string, n = 5) => {
  for (let i = 0; i < n; i++) await makeTag({ pageId, name: `tag${i}` });
};

describe("Page publish", () => {
  describe("POST /api/new-page/:id", () => {
    it("public: status transitions to published, URL slug derived from title", async () => {
      const u = await createUser();
      const draft = await makeDraftPage({
        userId: u.id,
        type: "public",
        overrides: { ...complete, title: "Hello World from tests" },
      });
      await addTags(draft.id);

      const res = await request(app)
        .post(`/api/new-page/${draft.id}`)
        .set("authorization", u.token)
        .send();

      assert.equal(res.status, 200);
      const body = res.body as API.Pages.PublishPageResponse;
      assert.equal(body.username, u.username);
      assert.match(body.url, /hello-world/i);

      const row = await DB.find<{ status_id: number; url: string }>(
        `SELECT status_id, url FROM pages WHERE id = $1`,
        [draft.id],
      );
      assert.equal(row?.status_id, PAGE_STATUS.publishedId);
      assert.match(row!.url, /hello-world/i);
    });

    it("private: uses user-provided URL and deletes draft tags", async () => {
      const u = await createUser();
      const draft = await makeDraftPage({
        userId: u.id,
        type: "private",
        overrides: { ...complete, url: "my-private-page", title: "Private" },
      });
      // Tags should not survive a private publish.
      await makeTag({ pageId: draft.id, name: "leftover" });

      const res = await request(app)
        .post(`/api/new-page/${draft.id}`)
        .set("authorization", u.token)
        .send();

      assert.equal(res.status, 200);
      const body = res.body as API.Pages.PublishPageResponse;
      assert.equal(body.url, "my-private-page");

      const row = await DB.find<{ status_id: number; url: string }>(
        `SELECT status_id, url FROM pages WHERE id = $1`,
        [draft.id],
      );
      assert.equal(row?.status_id, PAGE_STATUS.publishedId);
      assert.equal(row?.url, "my-private-page");

      const tags = await DB.findMany<{ id: string }>(
        `SELECT id FROM tags WHERE page_id = $1`,
        [draft.id],
      );
      assert.equal(tags.length, 0);
    });

    it("validation: 400 for an empty draft; it stays a draft", async () => {
      const u = await createUser();
      const draft = await makeDraftPage({ userId: u.id, type: "private" });

      const res = await request(app)
        .post(`/api/new-page/${draft.id}`)
        .set("authorization", u.token)
        .send();
      assert.equal(res.status, 400);
      const row = await DB.find<{ status_id: number }>(`SELECT status_id FROM pages WHERE id = $1`, [draft.id]);
      assert.equal(row?.status_id, PAGE_STATUS.draftId);
    });

    it("validation: 400 for a public draft with fewer than 5 tags", async () => {
      const u = await createUser();
      const draft = await makeDraftPage({
        userId: u.id,
        type: "public",
        overrides: { ...complete, title: "A public page with few tags" },
      });
      await addTags(draft.id, 2);

      const res = await request(app).post(`/api/new-page/${draft.id}`).set("authorization", u.token).send();
      assert.equal(res.status, 400);
    });

    it("error: publishing an already-published page is rejected and its URL is kept", async () => {
      const u = await createUser();
      const page = await makePublishedPage({ userId: u.id, type: "public", url: "stable-title", title: "stable title" });

      const res = await request(app).post(`/api/new-page/${page.id}`).set("authorization", u.token).send();
      assert.equal(res.status, 400);
      const row = await DB.find<{ url: string }>(`SELECT url FROM pages WHERE id = $1`, [page.id]);
      assert.equal(row?.url, "stable-title");
    });

    it("private URLs are per author: another user's identical URL doesn't block publishing", async () => {
      const a = await createUser();
      const b = await createUser();
      await makePublishedPage({ userId: a.id, type: "private", url: "notes" });
      const draft = await makeDraftPage({
        userId: b.id,
        type: "private",
        overrides: { ...complete, title: "Bob's notes", url: "notes" },
      });

      const res = await request(app).post(`/api/new-page/${draft.id}`).set("authorization", b.token).send();
      assert.equal(res.status, 200);
      assert.equal(res.body.url, "notes");
    });

    it("validation: 400 when the author already published a private page with that URL", async () => {
      const u = await createUser();
      await makePublishedPage({ userId: u.id, type: "private", url: "notes" });
      const draft = await makeDraftPage({
        userId: u.id,
        type: "private",
        overrides: { ...complete, title: "Second notes", url: "notes" },
      });

      const res = await request(app).post(`/api/new-page/${draft.id}`).set("authorization", u.token).send();
      assert.equal(res.status, 400);
    });
  });
});
