/* eslint-disable jsx-a11y/label-has-associated-control */
import React from "react";
import { observer } from "mobx-react";
import { AppContext } from "..";
import Text from "../misc/text";
import StationFixedRain from "./stationFixedRain";
import StationFloatingRain from "./stationFloatingRain";
import { t } from "../i18n/i18n";

type Props = {
  appContext: AppContext;
};

const StationRain = observer(({ appContext }: Props) => {
  const canViewHistory =
    appContext.authCtrl.authData.isAuth &&
    appContext.headerCtrl.headerData.isExternalID === false &&
    appContext.cCtrl.stationData.station?.canViewHistory === true;
  const isFloating =
    canViewHistory && appContext.cCtrl.stationData.floatingRainData;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-row items-center justify-between">
        <Text>{t("station.rainMm")}</Text>
        {canViewHistory && (
          <div className="flex items-center p-0.5 rounded-lg bg-black/30 border border-white/[0.06]">
            <button
              type="button"
              className={`segmented-btn ${!isFloating ? "active" : ""}`}
              onClick={() => {
                appContext.cCtrl.stationData.setFloatingRainData(false);
              }}
            >
              {t("station.fixed")}
            </button>
            <button
              type="button"
              className={`segmented-btn ${isFloating ? "active" : ""}`}
              onClick={() => {
                appContext.cCtrl.stationData.setFloatingRainData(true);
                appContext.cCtrl.fetchRainData();
              }}
            >
              {t("station.floating")}
            </button>
          </div>
        )}
      </div>
      {!isFloating && <StationFixedRain appContext={appContext} />}
      {isFloating && <StationFloatingRain appContext={appContext} />}
    </div>
  );
});

export default StationRain;
