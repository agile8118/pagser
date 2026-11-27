import { strict as assert } from "node:assert";
import request from "supertest";
import app from "../src/app.js";
import { DB } from "../src/database/index.js";
import { API, ApiMessages } from "@pagser/common";
import { createUser, login } from "./helpers/auth.js";

// Reads the code that /api/settings/email/send-code stored for `email`
const codeFor = async (email: string) =>
  (await DB.find<{ code: number }>(`SELECT code FROM email_codes WHERE email = $1`, [email]))?.code;

describe("Settings", () => {
  describe("GET /api/settings/email", () => {
    it("happy: returns the user's email", async () => {
      const u = await createUser();
      const res = await request(app)
        .get("/api/settings/email")
        .set("authorization", u.token);
      assert.equal(res.status, 200);
      const body = res.body as API.Settings.GetEmailResponse;
      assert.equal(body.email, u.email);
    });
  });

  describe("changing the email (send-code, then PATCH)", () => {
    it("happy: code sent to the new address, then the email is updated", async () => {
      const u = await createUser();
      const send = await request(app)
        .post("/api/settings/email/send-code")
        .set("authorization", u.token)
        .send({ email: "new@test.local", password: u.password });
      assert.equal(send.status, 200);

      const code = await codeFor("new@test.local");
      assert.ok(code, "a code should be stored for the new address");

      const res = await request(app)
        .patch("/api/settings/email")
        .set("authorization", u.token)
        .send({ email: "new@test.local", password: u.password, code });
      assert.equal(res.status, 200);

      const row = await DB.find<{ email: string }>(`SELECT email FROM users WHERE id = $1`, [u.id]);
      assert.equal(row?.email, "new@test.local");
    });

    it("security: 403 without the current password", async () => {
      const u = await createUser();
      const res = await request(app)
        .post("/api/settings/email/send-code")
        .set("authorization", u.token)
        .send({ email: "other@test.local", password: "wrong-password1A" });
      assert.equal(res.status, 403);
      assert.equal(res.body.message, ApiMessages.INCORRECT_PASSWORD);
    });

    it("security: the email doesn't change without the right code", async () => {
      const u = await createUser();
      await request(app)
        .post("/api/settings/email/send-code")
        .set("authorization", u.token)
        .send({ email: "unverified@test.local", password: u.password });

      const res = await request(app)
        .patch("/api/settings/email")
        .set("authorization", u.token)
        .send({ email: "unverified@test.local", password: u.password, code: "00000" });
      assert.equal(res.status, 400);
      const row = await DB.find<{ email: string }>(`SELECT email FROM users WHERE id = $1`, [u.id]);
      assert.equal(row?.email, u.email);
    });

    it("validation: 400 for a malformed email", async () => {
      const u = await createUser();
      const res = await request(app)
        .post("/api/settings/email/send-code")
        .set("authorization", u.token)
        .send({ email: "not-an-email", password: u.password });
      assert.equal(res.status, 400);
    });

    it("conflict: 422 when email is taken by another user", async () => {
      const a = await createUser();
      const b = await createUser();
      const res = await request(app)
        .post("/api/settings/email/send-code")
        .set("authorization", b.token)
        .send({ email: a.email, password: b.password });
      assert.equal(res.status, 422);
    });
  });

  describe("PATCH /api/settings/password", () => {
    it("happy: new password works at login", async () => {
      const u = await createUser();
      const newPassword = "Brandnew1!";
      const res = await request(app)
        .patch("/api/settings/password")
        .set("authorization", u.token)
        .send({ currentPassword: u.password, password: newPassword });
      assert.equal(res.status, 200);

      const token = await login(u.email, newPassword);
      assert.ok(token);
    });

    it("security: 403 when the current password is wrong", async () => {
      const u = await createUser();
      const res = await request(app)
        .patch("/api/settings/password")
        .set("authorization", u.token)
        .send({ currentPassword: "Nope12345", password: "Brandnew1!" });
      assert.equal(res.status, 403);
    });

    it("validation: 400 for a weak new password", async () => {
      const u = await createUser();
      const res = await request(app)
        .patch("/api/settings/password")
        .set("authorization", u.token)
        .send({ currentPassword: u.password, password: "a" });
      assert.equal(res.status, 400);
    });

    it("security: other sessions are signed out, the current one stays", async () => {
      const u = await createUser();
      const otherSession = await login(u.email, u.password);

      const res = await request(app)
        .patch("/api/settings/password")
        .set("authorization", u.token)
        .send({ currentPassword: u.password, password: "Brandnew1!" });
      assert.equal(res.status, 200);

      const same = await request(app).get("/api/profile").set("authorization", u.token);
      assert.equal(same.status, 200);
      const other = await request(app).get("/api/profile").set("authorization", otherSession);
      assert.equal(other.status, 401);
    });
  });
});
