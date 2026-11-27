import type {
  CpeakRequest as Request,
  CpeakResponse as Response,
  Next as NextFunction,
} from "cpeak";
import crypto from "crypto";
import vl from "validator";
import { validate, ApiMessages, RESET_LINK_EXPIRY_HOURS, API } from "@pagser/common";
import { DB } from "../../database/index.js";
import { IUser } from "../../database/types.js";
import { consumeEmailCode } from "../services/emailCodes.js";

// Usernames that would collide with app routes like /api/:username/:url or /:username/:url
export const RESERVED_USERNAMES = new Set([
  "admin", "administrator", "api", "api-docs", "auth", "collection", "collections",
  "comment", "comments", "feed", "forgot-password", "history", "home", "images",
  "landing", "liked-pages", "login", "logout", "new-page", "pages", "privacy-policy",
  "profile", "public-pages", "read-later", "register", "render", "reset-password",
  "scripts", "send-code", "settings", "subscription", "subscriptions", "support",
  "terms-of-use", "tinymce", "user-pages", "username-availability", "users",
  "verify-email", "views", "pagser",
]);

// --- Validators for ids --- //
const isId = (req: Request, res: Response, next: NextFunction) => {
  const id = req.params.id;

  if (vl.default.isNumeric(id)) {
    next();
  } else {
    throw { status: 400, message: ApiMessages.INVALID_ID };
  }
};

const isBodyUserId = (req: Request<Pick<API.Auth.ResetPasswordBody, "user_id">>, res: Response, next: NextFunction) => {
  const id = req.body!.user_id;

  if (id != null && vl.default.isNumeric(String(id))) {
    next();
  } else {
    throw { status: 400, message: ApiMessages.INVALID_ID };
  }
};

// Validate the user name
const name = (req: Request<Pick<API.Auth.SendCodeBody, "name">>, res: Response, next: NextFunction) => {
  const name = req.body?.name;

  if (
    typeof name === "string" &&
    !validate.isEmpty(name) &&
    validate.isAlpha(name) &&
    validate.len(name, 3, 30)
  ) {
    next();
  } else {
    throw { status: 400, message: ApiMessages.INVALID_NAME };
  }
};

// Validate the username user has provided
const username = (req: Request<Pick<API.Auth.SendCodeBody, "username">>, res: Response, next: NextFunction) => {
  const username = req.body?.username;

  if (
    typeof username !== "string" ||
    validate.isEmpty(username) ||
    !validate.len(username, 5, 15) ||
    !validate.isUsername(username)
  ) {
    throw { status: 400, message: ApiMessages.INVALID_USERNAME };
  }

  if (RESERVED_USERNAMES.has(username.toLowerCase())) {
    throw { status: 422, message: ApiMessages.USERNAME_IN_USE };
  }

  next();
};

// Check if we already have a user with the username that user has provided
const usernameAvailability = async (
  req: Request<API.Auth.UsernameAvailabilityBody>,
  res: Response,
  next: NextFunction,
) => {
  const username = req.body!.username;

  const result = await DB.find(
    `SELECT username FROM users WHERE LOWER(username) = LOWER($1)`,
    [username],
  );

  if (result) throw { status: 422, message: ApiMessages.USERNAME_IN_USE };

  next();
};

// Validate the user email
const email = async (req: Request<Pick<API.Auth.SendCodeBody, "email">>, res: Response, next: NextFunction) => {
  const email = req.body?.email;

  if (typeof email !== "string" || validate.isEmpty(email) || !vl.default.isEmail(email))
    throw { status: 400, message: ApiMessages.INVALID_EMAIL };

  next();
};

// validate the the email does not exist
const emailAvailability = async (
  req: Request<Pick<API.Auth.SendCodeBody, "email">>,
  res: Response,
  next: NextFunction,
) => {
  const result = await DB.find(`SELECT email FROM users WHERE email = $1`, [
    req.body!.email,
  ]);

  if (result) throw { status: 422, message: ApiMessages.EMAIL_IN_USE };

  next();
};

// Validate login credentials are present in the body
const loginCredentials = (req: Request<API.Auth.LoginBody>, res: Response, next: NextFunction) => {
  if (!req.body?.email || !req.body?.password) {
    throw { status: 400, message: ApiMessages.CREDENTIALS_REQUIRED };
  }
  next();
};

// Validate the password user has provided
const password = (req: Request<Pick<API.Auth.SendCodeBody, "password"> & Partial<Pick<API.Auth.SendCodeBody, "username">>>, res: Response, next: NextFunction) => {
  const password = req.body?.password;
  const username = req.body?.username;

  if (
    typeof password === "string" &&
    password !== username &&
    validate.isHardPassword(password) &&
    validate.len(password, 8, 30)
  ) {
    next();
  } else {
    throw { status: 400, message: ApiMessages.INVALID_PASSWORD };
  }
};

// Validate the email that we've sent to the user's email address for signing up
const userEmailVerificationCode = async (
  req: Request<Pick<API.Auth.RegisterBody, "userEmailVerificationCode" | "email">>,
  res: Response,
  next: NextFunction,
) => {
  await consumeEmailCode(req.body!.email, req.body!.userEmailVerificationCode);
  next();
};

// Verify the token that was sent to the user's email address for resetting their password
const passwordResetToken = async (
  req: Request<Pick<API.Auth.ResetPasswordBody, "token" | "user_id">>,
  res: Response,
  next: NextFunction,
) => {
  const token = req.body!.token;
  const userId = req.body!.user_id;

  const user = await DB.find<IUser>(
    "SELECT token_code, token_date FROM users WHERE id = $1",
    [userId],
  );

  if (!user || !user.token_date) throw { status: 400, message: ApiMessages.INVALID_LINK };

  const tokenDate = new Date(user.token_date);

  if (Date.now() - tokenDate.getTime() > RESET_LINK_EXPIRY_HOURS * 60 * 60 * 1000) {
    throw { status: 400, message: ApiMessages.LINK_EXPIRED };
  }

  const a = Buffer.from(String(token ?? ""));
  const b = Buffer.from(String(user.token_code ?? ""));
  if (!user.token_code || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw { status: 400, message: ApiMessages.INVALID_LINK };
  }

  next();
};

// --- Validators for page creation --- //
const isStage = (req: Request, res: Response, next: NextFunction) => {
  const stage = req.params.stage;

  if (
    stage === "initial-step" ||
    stage === "page-contents" ||
    stage === "page-thumbnail" ||
    stage === "final-step"
  ) {
    next();
  } else {
    throw { status: 400, message: ApiMessages.INVALID_PAGE_STAGE };
  }
};

// Validate page type
const pageType = (req: Request<API.Pages.NewDraftPageBody | API.Pages.UpdateDraftPageBody>, res: Response, next: NextFunction) => {
  const type = req.body?.page?.type;

  if (type !== "public" && type !== "private") {
    throw { status: 400, message: ApiMessages.INVALID_PAGE_TYPE };
  }

  next();
};

const validator = {
  isId,
  isBodyUserId,
  name,
  email,
  emailAvailability,
  password,
  loginCredentials,
  username,
  usernameAvailability,
  userEmailVerificationCode,
  passwordResetToken,
  // For page creation:
  isStage,
  pageType,
};

export default validator;
