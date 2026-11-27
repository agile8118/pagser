import type { CpeakRequest as Request, CpeakResponse as Response } from "cpeak";
import crypto from "crypto";
import sendEmail from "../services/email/index.js";
import { DB } from "../../database/index.js";
import { IUser } from "../../database/types.js";
import { ApiMessages, RESET_LINK_EXPIRY_HOURS, API } from "@pagser/common";
import keys from "../../config/keys.js";
import { issueEmailCode } from "../services/emailCodes.js";

// Sends a message to client to indicate that the username is available
const usernameAvailability = (req: Request, res: Response<API.Auth.UsernameAvailabilityResponse>) => {
  const body: API.Auth.UsernameAvailabilityResponse = {
    message: ApiMessages.USERNAME_AVAILABLE,
  };
  res.status(200).json(body);
};

// Send a code to the user email address to verify that user owns the email
const sendCode = async (req: Request<API.Auth.SendCodeBody>, res: Response<API.Auth.SendCodeResponse>) => {
  await issueEmailCode(req.body!.email);

  const body: API.Auth.SendCodeResponse = { message: ApiMessages.CODE_SENT };
  res.status(200).json(body);
};

// Registers a user and sends back a token
const register = async (req: Request<API.Auth.RegisterBody>, res: Response<API.Auth.RegisterResponse>) => {
  const email = req.body!.email;
  const password = req.body!.password;
  const username = req.body!.username;
  const name = req.body!.name;

  // hash the user password, the second argument is 'salt round'
  const hash = await req.hashPassword({ password });

  // insert the user in the database and use 'hash' as for the user's password
  let user: IUser;
  try {
    user = await DB.insert<IUser>("users", {
      name,
      email,
      username,
      password: hash,
      verified: true,
    });
  } catch (e: any) {
    // someone registered the same username/email between validation and insert
    if (e?.code === "23505") throw { status: 422, message: ApiMessages.USERNAME_IN_USE };
    throw e;
  }

  // issue a token for the newly registered user
  const token = await req.login({
    password,
    hashedPassword: hash,
    userId: String(user.id),
  });
  res.cookie("token", token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    signed: true,
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
  const body: API.Auth.RegisterResponse = { token };
  res.status(201).json(body);
};

// Logs a user in and gives them a token
const login = async (req: Request, res: Response<API.Auth.LoginResponse>) => {
  if (req.user && req._token) {
    res.cookie("token", req._token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      signed: true,
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });
    const body: API.Auth.LoginResponse = { token: req._token };
    res.json(body);
  }
};

// Sends an email to user's email address for them to use to reset their password
const forgotPassword = async (req: Request<API.Auth.ForgotPasswordBody>, res: Response<API.Auth.ForgotPasswordResponse>) => {
  const email = req.body!.email;

  const user = await DB.find<any>(`SELECT id FROM users WHERE email = $1`, [
    email,
  ]);

  // Respond the same way whether or not the account exists, so this endpoint can't be used
  // to find out which email addresses are registered
  const body: API.Auth.ForgotPasswordResponse = {
    message: ApiMessages.RESET_LINK_SENT,
  };
  if (!user) {
    res.status(200).json(body);
    return;
  }

  const code = crypto.randomBytes(32).toString("hex");
  const link = `${keys.domain}/forgot-password?t=${code}&i=${user.id}`;

  await DB.update(
    "users",
    { token_code: code, token_date: new Date() },
    `email = $3`,
    [email],
  );

  await sendEmail(email, "Reset your password", {
    htmlFile: "reset-password",
    templateData: {
      title: "Reset your password",
      link,
      expiresIn: `${RESET_LINK_EXPIRY_HOURS} hours`,
    },
  });

  res.status(200).json(body);
};

// Using the token that was sent to their email address, reset their password and update the database
const resetPassword = async (req: Request<API.Auth.ResetPasswordBody>, res: Response<API.Auth.ResetPasswordResponse>) => {
  const password = req.body!.password;
  const userId = req.body!.user_id;

  // find the user
  const user = await DB.find<IUser>(
    "SELECT token_code, token_date FROM users WHERE id = $1",
    [userId],
  );

  if (!user || !user.token_date) throw { status: 400, message: "invalid link" };

  const expiry =
    new Date(user.token_date).getTime() +
    RESET_LINK_EXPIRY_HOURS * 60 * 60 * 1000;
  if (Date.now() > expiry)
    throw { status: 400, message: "Reset link has expired." };

  // hash the user password, the second argument is 'salt round'
  const hash = await req.hashPassword({ password });

  // update the password and invalidate the reset link so it can only be used once
  await DB.update(
    "users",
    { password: hash, token_code: null, token_date: null },
    `id = $4`,
    [userId],
  );

  // whoever had access before the reset (possibly an attacker) is logged out everywhere
  await DB.query("DELETE FROM tokens WHERE user_id = $1", [userId]);

  const body: API.Auth.ResetPasswordResponse = {
    message: ApiMessages.PASSWORD_UPDATED,
  };
  res.status(200).json(body);
};

// Return the id and photo of the user if authenticated
const getAuth = async (req: Request, res: Response<API.Auth.GetAuthResponse>) => {
  if (req.user.id) {
    const user = await DB.find<IUser>(
      "SELECT id, photo_url FROM users WHERE id = $1",
      [req.user.id],
    );

    if (!user) throw { status: 401, message: "Unauthorized." };
    const body: API.Auth.GetAuthResponse = {
      user: { id: user.id, photo: user.photo_url ?? null },
    };
    res.status(200).json(body);
  } else {
    throw { status: 401, message: "Unauthorized." };
  }
};

const logout = async (req: Request, res: Response<API.Auth.LogoutResponse>) => {
  const token =
    (req.signedCookies?.token as string | false | undefined) ||
    (req.headers["authorization"] as string | undefined);
  if (token) await req.logout(token as string);
  res.clearCookie("token");
  const body: API.Auth.LogoutResponse = { message: ApiMessages.LOGGED_OUT };
  res.status(200).json(body);
};

const controller = {
  sendCode,
  usernameAvailability,
  register,
  login,
  logout,
  forgotPassword,
  resetPassword,
  getAuth,
};

export default controller;
