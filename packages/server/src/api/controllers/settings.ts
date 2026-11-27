import type {
  CpeakRequest as Request,
  CpeakResponse as Response,
} from "cpeak";
import vl from "validator";
import { verifyPassword } from "cpeak";
import { DB } from "../../database/index.js";
import { API, ApiMessages, validate } from "@pagser/common";
import { issueEmailCode, consumeEmailCode } from "../services/emailCodes.js";
import { getRequestToken, tokenIdOf } from "../services/guards.js";

// Throws unless `password` is the user's current password
const requireCurrentPassword = async (userId: string, password: unknown) => {
  const user = await DB.find<{ password: string }>(
    `SELECT password FROM users WHERE id = $1`,
    [userId],
  );
  if (!user) throw { status: 401, message: "Unauthorized." };
  if (typeof password !== "string" || !password || !(await verifyPassword(password, user.password))) {
    throw { status: 403, message: ApiMessages.INCORRECT_PASSWORD };
  }
};

// Validates a new email address for the current user and returns it
const checkNewEmail = async (userId: string, email: unknown): Promise<string> => {
  if (typeof email !== "string" || !vl.default.isEmail(email)) {
    throw { status: 400, message: ApiMessages.INVALID_EMAIL };
  }
  const current = await DB.find<{ email: string }>(`SELECT email FROM users WHERE id = $1`, [userId]);
  if (current?.email === email) throw { status: 400, message: ApiMessages.EMAIL_UNCHANGED };

  const existing = await DB.find<any>(
    `SELECT id FROM users WHERE email = $1 AND id != $2`,
    [email, userId],
  );
  if (existing) throw { status: 422, message: ApiMessages.EMAIL_IN_USE };
  return email;
};

// Fetch user's email
const fetchUserEmail = async (req: Request, res: Response<API.Settings.GetEmailResponse>) => {
  const userId = req.user.id;

  const user = await DB.find<{ email: string }>(
    `SELECT email FROM users WHERE id = $1`,
    [userId],
  );

  if (!user) throw { status: 404, message: "User not found" };

  const body: API.Settings.GetEmailResponse = { email: user.email };
  res.json(body);
};

// Step 1 of changing the email: confirm the password, then send a code to the new address
const sendEmailCode = async (req: Request<API.Settings.SendEmailCodeBody>, res: Response<API.Settings.SendEmailCodeResponse>) => {
  const userId = req.user.id;
  await requireCurrentPassword(userId, req.body?.password);
  const email = await checkNewEmail(userId, req.body?.email);

  await issueEmailCode(email);

  const body: API.Settings.SendEmailCodeResponse = { message: ApiMessages.CODE_SENT };
  res.json(body);
};

// Step 2: with the password and the code sent to the new address, switch the email
const updateUserEmail = async (req: Request<API.Settings.UpdateEmailBody>, res: Response<API.Settings.UpdateEmailResponse>) => {
  const userId = req.user.id;
  await requireCurrentPassword(userId, req.body?.password);
  const email = await checkNewEmail(userId, req.body?.email);
  await consumeEmailCode(email, req.body?.code);

  try {
    await DB.update(`users`, { email }, `id = $2`, [userId]);
  } catch (e: any) {
    if (e?.code === "23505") throw { status: 422, message: ApiMessages.EMAIL_IN_USE };
    throw e;
  }

  const body: API.Settings.UpdateEmailResponse = { message: "Email updated successfully" };
  res.json(body);
};

// Update user's password (requires the current one)
const updateUserPassword = async (req: Request<API.Settings.UpdatePasswordBody>, res: Response<API.Settings.UpdatePasswordResponse>) => {
  const userId = req.user.id;
  const { currentPassword, password } = req.body ?? ({} as API.Settings.UpdatePasswordBody);

  await requireCurrentPassword(userId, currentPassword);

  if (
    typeof password !== "string" ||
    !validate.isHardPassword(password) ||
    !validate.len(password, 8, 30)
  ) {
    throw { status: 400, message: ApiMessages.INVALID_PASSWORD };
  }

  const hashedPassword = await req.hashPassword({ password });

  await DB.update(`users`, { password: hashedPassword }, `id = $2`, [userId]);

  // Sign out every other session; the one making this request stays logged in
  const currentTokenId = tokenIdOf(getRequestToken(req));
  await DB.query(
    `DELETE FROM tokens WHERE user_id = $1 AND id IS DISTINCT FROM $2::text`,
    [userId, currentTokenId ?? null],
  );

  const body: API.Settings.UpdatePasswordResponse = { message: "Password updated successfully" };
  res.json(body);
};

const controller = {
  fetchUserEmail,
  sendEmailCode,
  updateUserEmail,
  updateUserPassword,
};

export default controller;
