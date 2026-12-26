import React from "react";
import { observer } from "mobx-react";
import { LoadImg } from "../misc/loadImg";
import Text from "../misc/text";
import Time from "../misc/time";
import { AppContext } from "..";
import { t } from "../i18n/i18n";

type Props = {
  appContext: AppContext;
};

const ForecastHeader = observer(({ appContext }: Props) => (
  <div className="flex flex-col gap-4">
    <div className="flex flex-row items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-2 sm:gap-3">
        <Text>{t("forecast.title")}</Text>
        <span className="live-pulse bg-white/5 border border-white/10 text-cyan">
          <span className="live-pulse-dot" />
          <span>{t("forecast.source")}</span>
        </span>
      </div>
      <button
        type="button"
        aria-label={t("header.reload")}
        className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-light/70 hover:text-light transition-all border border-white/10 cursor-pointer shadow-sm shrink-0"
        onClick={() => {
          appContext.forecastCtrl.fetchData();
          appContext.forecastCtrl.fetchAstronomicalData(new Date());
        }}
      >
        <LoadImg
          rotate={appContext.forecastCtrl.forecastData.loading}
          src="icons8-refresh-25.svg"
          alt={t("forecast.refresh")}
        />
      </button>
    </div>
    <div className="grid grid-cols-2 gap-2.5 sm:gap-4">
      <div className="glass !p-4 rounded-xl border border-white/10 flex flex-col justify-center shadow-sm">
        <Time
          label={t("forecast.sunrise")}
          time={appContext.forecastCtrl.forecastData.sunrise}
          format="HH:mm"
          old={false}
        />
      </div>
      <div className="glass !p-4 rounded-xl border border-white/10 flex flex-col justify-center shadow-sm">
        <Time
          label={t("forecast.sunset")}
          time={appContext.forecastCtrl.forecastData.sunset}
          format="HH:mm"
          old={false}
        />
      </div>
    </div>
  </div>
));

export default ForecastHeader;
