import { lazy, Suspense } from "react";
import { observer } from "mobx-react";
import Station from "./station/station";
import Header from "./header/header";
import type { AppContext } from "./appContext";
import Forecast from "./forecast/forecast";
import About from "./about";
import Dom from "./dom/dom";
import { Container } from "./misc/container";

// The chart library and the map are only for those who see the history.
const Charts = lazy(() => import("./charts/charts"));

type Props = {
  appContext: AppContext;
};

function History({ appContext }: Props) {
  return (
    <Suspense fallback={<Container className="min-h-[30rem]" />}>
      <Charts appContext={appContext} />
    </Suspense>
  );
}

const HomePage = observer(({ appContext }: Props) => {
  console.debug("Homepage render", appContext.authCtrl.authData.isAuth);

  const showStation: boolean =
    appContext.headerCtrl.headerData.station != null &&
    appContext.headerCtrl.headerData.station.id !== "dom";
  const showDom: boolean =
    appContext.headerCtrl.headerData.station != null &&
    appContext.headerCtrl.headerData.station.id === "dom";
  const showForecast: boolean =
    appContext.forecastCtrl.forecastData.station != null &&
    appContext.headerCtrl.headerData.station?.id !== "dom";
  const showAbout: boolean =
    appContext.authCtrl.authData.isAuth === false &&
    appContext.headerCtrl.headerData.isExternalID === false;
  const showCharts: boolean =
    appContext.chartsCtrl.chartsData.station != null &&
    appContext.authCtrl.authData.isAuth === true &&
    appContext.headerCtrl.headerData.isExternalID === false &&
    appContext.chartsCtrl.chartsData.station.canViewHistory === true;

  return (
    <div className="max-w-7xl mx-auto px-3 py-3 flex flex-col gap-5">
      <div className="relative z-50">
        <Header appContext={appContext} />
      </div>
      <div className="flex flex-col gap-5 relative z-0">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {(showStation || showDom) && (
            <div
              className={`w-full flex flex-col lg:sticky lg:top-4 lg:self-start ${
                showDom
                  ? "lg:col-span-5 xl:col-span-5"
                  : "lg:col-span-5 xl:col-span-4"
              }`}
            >
              {showStation && (
                <Station appContext={appContext} className="h-full" />
              )}
              {showDom && <Dom appContext={appContext} className="h-full" />}
            </div>
          )}
          <div
            className={`flex flex-col gap-5 min-w-0 w-full ${
              showDom
                ? "lg:col-span-7 xl:col-span-7"
                : "lg:col-span-7 xl:col-span-8"
            }`}
          >
            {showForecast && (
              <Forecast appContext={appContext} className="h-full" />
            )}
            {showAbout && <About className="h-full max-w-none!" />}
            {/* Dom has no forecast/map: fill the right column with history */}
            {showDom && showCharts && <History appContext={appContext} />}
          </div>
        </div>
        {showCharts && !showDom && <History appContext={appContext} />}
      </div>
    </div>
  );
});

export default HomePage;
