import React from "react";
import { observer } from "mobx-react";
import { LoadImg } from "../misc/loadImg";
import Text from "../misc/text";
import { AppContext } from "..";
import Time from "../misc/time";
import { t } from "../i18n/i18n";

type Props = {
  appContext: AppContext;
};

const StationHeader = observer(({ appContext }: Props) => (
  <div className="flex flex-col gap-4">
    <div className="flex flex-row justify-between">
      <Text>{t("station.currentData")}</Text>
      <button
        type="button"
        aria-label={t("header.reload")}
        onClick={() => {
          appContext.cCtrl.fetchData();
          appContext.cCtrl.fetchTrendData();
        }}
      >
        <LoadImg
          rotate={appContext.cCtrl.stationData.loading}
          src="icons8-refresh-25.svg"
          alt=""
        />
      </button>
    </div>
    <div className="flex flex-row">
      <div className="flex flex-col gap-4 basis-1/2">
        <Time
          label={t("station.dataDate")}
          time={appContext.cCtrl.stationData.data.timestamp}
          format="DD MMM YYYY"
          old={appContext.cCtrl.stationData.oldData}
        />
      </div>
      <div className="flex flex-col gap-4 basis-1/2">
        <Time
          label={t("station.dataTime")}
          time={appContext.cCtrl.stationData.data.timestamp}
          format="HH:mm:ss"
          old={appContext.cCtrl.stationData.oldData}
        />
      </div>
    </div>
  </div>
));

export default StationHeader;
