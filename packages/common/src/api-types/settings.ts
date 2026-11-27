export namespace Settings {
  // GET /api/settings/email
  export interface GetEmailResponse { email: string; }

  // POST /api/settings/email/send-code — emails a verification code to the new address
  export interface SendEmailCodeBody { email: string; password: string; }
  export interface SendEmailCodeResponse { message: string; }

  // PATCH /api/settings/email
  export interface UpdateEmailBody { email: string; password: string; code: string | number; }
  export interface UpdateEmailResponse { message: string; }

  // PATCH /api/settings/password
  export interface UpdatePasswordBody { currentPassword: string; password: string; }
  export interface UpdatePasswordResponse { message: string; }
}
