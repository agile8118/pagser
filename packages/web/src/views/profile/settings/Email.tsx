import React, { useState, useEffect } from "react";
import { request, alert, redirectToLogin, loadingModal, validate, API } from "@pagser/common";
import { Loading, Input, Button } from "@pagser/reusable";

// Changing the email takes two steps: confirm the current password and send a code to the
// new address, then enter that code. The address only changes once the code is verified.
const Email = () => {
  const [loading, setLoading] = useState(false);
  const [currentEmail, setCurrentEmail] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"enter-email" | "enter-code">("enter-email");

  useEffect(() => {
    (async () => {
      setLoading(true);
      try {
        const response = await request.get<API.Settings.GetEmailResponse>(`/settings/email`, {
          auth: true,
          alert: false,
        });
        setCurrentEmail(response.email);
        setEmail(response.email);
      } catch (e: any) {
        if (e.status === 401) {
          redirectToLogin("Please log in to access your profile.");
        }
      }

      setLoading(false);
    })();
  }, []);

  const emailChanged = email.trim() !== currentEmail;
  const emailValid = validate.isEmail(email.trim());

  const sendCode = async () => {
    loadingModal("Sending a verification code...");
    try {
      await request.post<API.Settings.SendEmailCodeResponse, API.Settings.SendEmailCodeBody>(
        `/settings/email/send-code`,
        { email: email.trim(), password },
        { auth: true }
      );
      setStep("enter-code");
      alert(`We sent a verification code to ${email.trim()}.`, "success");
    } catch (e) {}
    loadingModal();
  };

  const confirmChange = async () => {
    loadingModal("Updating your email...");
    try {
      await request.patch<API.Settings.UpdateEmailResponse, API.Settings.UpdateEmailBody>(
        `/settings/email`,
        { email: email.trim(), password, code: code.trim() },
        { auth: true }
      );
      setCurrentEmail(email.trim());
      setPassword("");
      setCode("");
      setStep("enter-email");
      alert("Your email was updated successfully.", "success");
    } catch (e) {}
    loadingModal();
  };

  if (loading) {
    return (
      <>
        <div className="form__group margin-bottom-0">
          <label className="form__label">Change Your Email</label>
        </div>
        <div className="left-content">
          <Loading />
        </div>
      </>
    );
  }

  return (
    <form
      className="form"
      onSubmit={(event) => {
        event.preventDefault();
        if (step === "enter-email") sendCode();
        else confirmChange();
      }}
    >
      <div className="form-roup">
        <Input
          label="Change Your Email"
          type="text"
          value={email}
          placeholder="Your New Email"
          disabled={step === "enter-code"}
          onChange={(value) => {
            setEmail(value);
          }}
        />
      </div>
      {emailChanged && (
        <div className="margin-top-1">
          <Input
            type="password"
            value={password}
            placeholder="Current Password"
            autoComplete="current-password"
            disabled={step === "enter-code"}
            onChange={(value) => setPassword(value)}
          />
        </div>
      )}
      {step === "enter-code" && (
        <div className="margin-top-1">
          <Input
            type="text"
            value={code}
            placeholder="Verification code from the email"
            autoComplete="one-time-code"
            onChange={(value) => setCode(value)}
          />
        </div>
      )}
      <div className="u-flex-text-right margin-top-2">
        {step === "enter-code" && (
          <Button
            rounded={true}
            color="default"
            type="button"
            onClick={() => {
              setStep("enter-email");
              setCode("");
            }}
          >
            Cancel
          </Button>
        )}
        <Button
          rounded={true}
          outlined={true}
          color="blue"
          type="submit"
          disabled={
            step === "enter-email"
              ? !emailChanged || !emailValid || password.length === 0
              : code.trim().length === 0
          }
        >
          {step === "enter-email" ? "Send code" : "Confirm"}
        </Button>
      </div>
    </form>
  );
};

export default Email;
