import * as _Auth from "./auth";
import * as _Pages from "./pages";
import * as _UserPages from "./userPages";
import * as _Uploader from "./uploader";
import * as _Profile from "./profile";
import * as _Settings from "./settings";
import * as _Collection from "./collection";
import * as _Comment from "./comment";
import * as _History from "./history";
import * as _ReadLater from "./readLater";
import * as _Rating from "./rating";
import * as _Subscription from "./subscription";
import * as _PublicProfile from "./publicProfile";
import * as _Analytics from "./analytics";

export namespace API {
  export import Auth = _Auth.Auth;
  export import Pages = _Pages.Pages;
  export import UserPages = _UserPages.UserPages;
  export import Uploader = _Uploader.Uploader;
  export import Profile = _Profile.Profile;
  export import Settings = _Settings.Settings;
  export import Collection = _Collection.Collection;
  export import Comment = _Comment.Comment;
  export import History = _History.History;
  export import ReadLater = _ReadLater.ReadLater;
  export import Rating = _Rating.Rating;
  export import Subscription = _Subscription.Subscription;
  export import PublicProfile = _PublicProfile.PublicProfile;
  export import Analytics = _Analytics.Analytics;
}
