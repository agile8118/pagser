import { strict as assert } from "node:assert";
import request from "supertest";
import app from "../src/app.js";
import { DB } from "../src/database/index.js";
import { API } from "@pagser/common";
import { createUser } from "./helpers/auth.js";
import { makePublishedPage } from "./helpers/factories/index.js";

describe("Page edit", () => {
  describe("GET /api/pages/:id/edit", () => {
    it("happy: owner gets the page payload for editing", async () => {
      const u = await createUser();
      const page = await makePublishedPage({
        userId: u.id,
        type: "public",
        url: "edit-target",
        title: "Editable",
      });

      const res = await request(app)
        .get(`/api/pages/${page.id}/edit`)
        .set("authorization", u.token);

      assert.equal(res.status, 200);
      const body = res.body as API.Pages.FetchEditPageResponse;
      assert.equal(body.page.title, "Editable");
      assert.equal(body.page.type, "public");
    });
  });

  describe("PUT /api/pages/:id", () => {
    it("happy: owner updates title and brief_description", async () => {
      const u = await createUser();
      const page = await makePublishedPage({
        userId: u.id,
        type: "public",
        url: "to-update",
      });

      const res = await request(app)
        .put(`/api/pages/${page.id}`)
        .set("authorization", u.token)
        .send({
          page: {
            title: "A brand new page title",
            briefDes: "A new brief description that is long enough to pass.",
            body: "<p>updated body</p>",
            targets: "New targets for the updated page",
            tags: ["tag1", "tag2", "tag3", "tag4", "tag5"],
            configurations: {
              anonymously: false,
              comments: false,
              rating: false,
              links: false,
            },
          },
        });

      assert.equal(res.status, 200);
      const body = res.body as API.Pages.UpdatePageResponse;
      assert.equal(body.username, u.username);

      const row = await DB.find<{ title: string; brief_description: string }>(
        `SELECT title, brief_description FROM pages WHERE id = $1`,
        [page.id],
      );
      assert.equal(row?.title, "A brand new page title");
      assert.equal(row?.brief_description, "A new brief description that is long enough to pass.");
    });

    it("validation: 400 when the edit breaks the publish rules (too few tags)", async () => {
      const u = await createUser();
      const page = await makePublishedPage({ userId: u.id, type: "public", url: "bad-edit" });

      const res = await request(app)
        .put(`/api/pages/${page.id}`)
        .set("authorization", u.token)
        .send({
          page: {
            title: "A brand new page title",
            briefDes: "A new brief description that is long enough to pass.",
            body: "<p>updated body</p>",
            targets: "New targets for the updated page",
            tags: ["only-one"],
          },
        });
      assert.equal(res.status, 400);
    });

    it("validation: 400 for a private URL with slashes or spaces", async () => {
      const u = await createUser();
      const page = await makePublishedPage({ userId: u.id, type: "private", url: "fine-url" });

      const res = await request(app)
        .put(`/api/pages/${page.id}`)
        .set("authorization", u.token)
        .send({ page: { title: "t", briefDes: "b", body: "<p>x</p>", url: "has spaces/and/slashes" } });
      assert.equal(res.status, 400);
      const row = await DB.find<{ url: string }>(`SELECT url FROM pages WHERE id = $1`, [page.id]);
      assert.equal(row?.url, "fine-url");
    });

    it("private URLs are per author: two users can both use the same URL", async () => {
      const a = await createUser();
      const b = await createUser();
      await makePublishedPage({ userId: a.id, type: "private", url: "notes" });
      const page = await makePublishedPage({ userId: b.id, type: "private", url: "bob-notes" });

      const res = await request(app)
        .put(`/api/pages/${page.id}`)
        .set("authorization", b.token)
        .send({ page: { title: "t", briefDes: "b", body: "<p>x</p>", url: "notes" } });
      assert.equal(res.status, 200);
      assert.equal(res.body.url, "notes");
    });
  });

  describe("GET /api/:username/:url/edit", () => {
    it("happy: private page edit lookup by username + url returns the page", async () => {
      const u = await createUser();
      const page = await makePublishedPage({
        userId: u.id,
        type: "private",
        url: "secret-edit",
        title: "Secret",
      });

      const res = await request(app)
        .get(`/api/${u.username}/${page.url}/edit`)
        .set("authorization", u.token);

      assert.equal(res.status, 200);
      const body = res.body as API.Pages.FetchEditPageResponse;
      assert.equal(body.page.title, "Secret");
      assert.equal(body.page.type, "private");
    });
  });
});
