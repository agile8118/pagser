import React, { useState, useEffect } from "react";
import { Loading, Button, ConfirmModal, Input } from "@pagser/reusable";
import { util, request, loadingModal, alert, validate, API } from "@pagser/common";
import { useNavigate } from "react-router-dom";

interface IProps {
  username: string;
  commentsDisabled: boolean;
  ratingsDisabled: boolean;
  anonymously: boolean;
  url: string;
  usedUrls: string[];
}

const FinalStepPrivate = (props: IProps) => {
  const [commentsDisabled, setCommentsDisabled] = useState(props.commentsDisabled);
  const [ratingsDisabled, setRatingsDisabled] = useState(props.ratingsDisabled);
  const [anonymously, setAnonymously] = useState(props.anonymously);
  const [url, setUrl] = useState(props.url);
  const [urlError, setUrlError] = useState("");
  const [publishBtnLoading, setPublishBtnLoading] = useState(false);

  const navigate = useNavigate();

  useEffect(() => {
    loadingModal("Loading...");
    updatePage(() => {
      loadingModal();
    });
  }, [ratingsDisabled, commentsDisabled, anonymously]);

  useEffect(() => {
    // check for URL validation on change
    if (url) checkUrlValidation();
  }, [url]);

  // Toggle each switch button
  const onSwitchClicked = (role: "comments" | "rating" | "anonymously") => {
    switch (role) {
      case "comments":
        setCommentsDisabled(!commentsDisabled);
        break;
      case "rating":
        setRatingsDisabled(!ratingsDisabled);
        break;
      case "anonymously":
        setAnonymously(!anonymously);
        break;
    }
  };

  // Check to see if a chosen URL is valid
  const checkUrlValidation = () => {
    const errMsg = validate.page("private").url(url, props.usedUrls);

    if (errMsg) {
      setUrlError(errMsg);
      return false;
    }

    setUrlError("");
    return true;
  };

  // Sends a request to the server to update the draft page
  const updatePage = async (callback?: () => void) => {
    const page: API.Pages.UpdateDraftFinalStepPrivateBody["page"] = {
      type: "private",
      comments_disabled: commentsDisabled,
      ratings_disabled: ratingsDisabled,
      anonymously: anonymously,
      url: url,
    };

    try {
      await request.patch<API.Pages.UpdateDraftPageResponse, API.Pages.UpdateDraftFinalStepPrivateBody>(
        `/new-page/final-step/${util.getParameterByName(
          "id",
          window.location.href
        )}`,
        {
          page,
        },
        {
          auth: true,
        }
      );

      if (callback) callback();
    } catch (e) {
      if (callback) loadingModal();
      navigate(`/new-page/initial-step`);
    }
  };

  const onSubmitButtonClicked = () => {
    if (!checkUrlValidation())
      return (document.querySelector("#url") as HTMLInputElement).focus();

    setPublishBtnLoading(true);
    updatePage(async () => {
      const pageId = util.getParameterByName("id", window.location.href);
      try {
        const response = await request.post<API.Pages.PublishPageResponse>(`/new-page/${pageId}`, null, {
          auth: true,
        });

        navigate(
          `/new-page/message?type=private&status=success&url=${response.url}&username=${response.username}`
        );
      } catch (error: any) {
        // 400 = the page didn't pass validation; show the reason and a way back to fix it
        if (error?.status === 400) {
          const reason = encodeURIComponent(error.message?.message ?? "");
          navigate(
            `/new-page/message?type=private&status=error-contents&id=${pageId}&reason=${reason}`
          );
        } else {
          navigate(`/new-page/message?type=private&status=error`);
        }
      }

      setPublishBtnLoading(false);
      loadingModal();
    });
  };

  const onBackButtonClicked = () => {
    updatePage(() => {
      loadingModal();
      navigate(
        `/new-page/attach-files?id=${util.getParameterByName(
          "id",
          window.location.href
        )}`
      );
    });
  };

  return (
    <React.Fragment>
      {/* Back button */}
      <button
        className="button-text button-text--big a-11"
        onClick={() => {
          onBackButtonClicked();
        }}
      >
        <i className="fa fa-arrow-left" aria-hidden="true" /> Back
      </button>

      <div className="center-content">
        <h3 className="heading-tertiary">Configurations and URL</h3>
      </div>

      <div className="page-new__final-step">
        <div className="new-page-final-step__switches">
          <div className="new-page-final-step__switch">
            <label>Disable Comments</label>
            <div className="tooltip tooltip-top tooltip--info">
              <a href="#" className="tooltip__icon">
                ?
              </a>
              <span className="tooltip__text">
                When disabled, visitors cannot leave comments on your page.
              </span>
            </div>
            <button
              data-testid="toggle-comments"
              className="btn-i btn-i-blue"
              onClick={() => onSwitchClicked("comments")}
            >
              <i
                className={
                  commentsDisabled ? "fa fa-2x fa-toggle-on" : "fa fa-2x fa-toggle-off"
                }
                aria-hidden="true"
              />
            </button>
            <input type="hidden" value="false" />
          </div>

          <div className="new-page-final-step__switch">
            <label>Disable Rating</label>
            <div className="tooltip tooltip-top tooltip--info">
              <a href="#" className="tooltip__icon">
                ?
              </a>
              <span className="tooltip__text">
                When disabled, visitors cannot like or rate your page.
              </span>
            </div>
            <button
              data-testid="toggle-rating"
              className="btn-i btn-i-blue"
              onClick={() => onSwitchClicked("rating")}
            >
              <i
                className={
                  ratingsDisabled ? "fa fa-2x fa-toggle-on" : "fa fa-2x fa-toggle-off"
                }
                aria-hidden="true"
              />
            </button>
            <input type="hidden" value="false" />
          </div>

          <div className="new-page-final-step__switch">
            <label>Create This Page Anonymously</label>
            <div className="tooltip tooltip-top tooltip--info">
              <a href="#" className="tooltip__icon">
                ?
              </a>
              <span className="tooltip__text">
                When enabled, your name will not appear on the page. It will be posted anonymously.
              </span>
            </div>
            <button
              data-testid="toggle-anonymously"
              className="btn-i btn-i-blue"
              onClick={() => onSwitchClicked("anonymously")}
            >
              <i
                className={
                  anonymously
                    ? "fa fa-2x fa-toggle-on"
                    : "fa fa-2x fa-toggle-off"
                }
                aria-hidden="true"
              />
            </button>
            <input type="hidden" value="false" />
          </div>
        </div>

        <div className="form-group">
          <Input
            id="url"
            testId="config-url"
            label="URL"
            placeholder="Choose a URL for your page."
            type="text"
            error={urlError}
            value={url}
            onBlur={() => {
              updatePage();
              checkUrlValidation();
            }}
            onChange={(value) => {
              setUrl(util.convertToUrl(value));
            }}
          />

          <p className="url__display">
            pagser.com/{props.username}/{url}
          </p>
          <div className="url__note">
            <strong>Important note about URL:</strong>
            <p>
              Share this URL with anyone you want to give access to. It is the
              only way others can find and view this page.
            </p>
          </div>
        </div>
      </div>

      {/* Publish button */}
      <div className="u-flex-text-center">
        <Button
          testId="final-step-publish"
          onClick={() => {
            onSubmitButtonClicked();
          }}
          loading={publishBtnLoading}
          color="green"
        >
          Publish
          <i className="fa fa-globe button__icon-right"></i>
        </Button>
      </div>
    </React.Fragment>
  );
};

export default FinalStepPrivate;
