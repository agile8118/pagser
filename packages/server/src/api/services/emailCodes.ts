import crypto from "crypto";
import { ApiMessages, CODE_EXPIRY_MINUTES } from "@pagser/common";
import { DB } from "../../database/index.js";
import sendEmail from "./email/index.js";

const MAX_ATTEMPTS = 5;

// Creates a fresh 5-digit code for `email` (replacing any previous one) and emails it
export async function issueEmailCode(email: string): Promise<void> {
  const code = crypto.randomInt(10000, 100000);

  await DB.delete("email_codes", "email = $1", [email]);
  await DB.insert("email_codes", {
    email,
    code,
    expires_at: new Date(Date.now() + CODE_EXPIRY_MINUTES * 60 * 1000),
  });

  await sendEmail(email, "Verify your email address", {
    htmlFile: "verify-email",
    templateData: {
      title: "Verify your email address",
      code,
      expiresIn: `${CODE_EXPIRY_MINUTES} minutes`,
    },
  });
}

// Checks `code` against the one issued for `email`. On success the code is consumed;
// on failure an error is thrown, and after too many wrong guesses the code is discarded.
export async function consumeEmailCode(email: string, code: unknown): Promise<void> {
  // Count the attempt atomically so parallel guesses can't all see the same attempt count
  const row = await DB.find<{ code: number; attempts: number }>(
    `UPDATE email_codes SET attempts = attempts + 1
      WHERE email = $1 AND expires_at > NOW()
      RETURNING code, attempts`,
    [email],
  );

  if (!row) throw { status: 400, message: ApiMessages.INVALID_CODE };

  if (row.attempts > MAX_ATTEMPTS) {
    await DB.delete("email_codes", "email = $1", [email]);
    throw { status: 429, message: ApiMessages.TOO_MANY_ATTEMPTS };
  }

  if (row.code !== Number(code)) {
    if (row.attempts >= MAX_ATTEMPTS) {
      await DB.delete("email_codes", "email = $1", [email]);
      throw { status: 429, message: ApiMessages.TOO_MANY_ATTEMPTS };
    }
    throw { status: 400, message: ApiMessages.INVALID_CODE };
  }

  await DB.delete("email_codes", "email = $1", [email]);
}
