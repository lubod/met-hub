import { observer } from "mobx-react";
import HomePage from "./homepage";
import SettingsView from "./settings/settings";
import type { AppContext } from "./appContext";

type AppProps = {
  appContext: AppContext;
};

const App = observer(({ appContext }: AppProps) => {
  console.debug(
    "App render",
    appContext.authCtrl.authData.isAuth,
    window.location.pathname,
    appContext.authCtrl.authData.location,
  );

  return (
    <div className="App">
      {appContext.authCtrl.authData.loginError && (
        <div
          role="alert"
          className="fixed top-4 right-4 z-[120] max-w-sm rounded-xl border border-red/50 bg-dark/95 px-4 py-3 text-sm text-light shadow-xl flex items-start gap-3"
        >
          <span className="flex-1">
            {appContext.authCtrl.authData.loginError}
          </span>
          <button
            type="button"
            aria-label="Dismiss"
            className="text-light/70 hover:text-light leading-none px-1"
            onClick={() => appContext.authCtrl.authData.setLoginError(null)}
          >
            ×
          </button>
        </div>
      )}
      {appContext.authCtrl.authData.location === "/settings" ? (
        <SettingsView appContext={appContext} />
      ) : (
        <HomePage appContext={appContext} />
      )}
    </div>
  );
});

export default App;
