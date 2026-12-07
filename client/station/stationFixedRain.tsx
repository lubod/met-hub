import React from "react";
import { observer } from "mobx-react";
import { STATION_MEASUREMENTS_DESC } from "../../common/stationModel";
import { AppContext } from "..";
import NumberDataAlone from "../misc/numberDataAlone";
import { tSensor } from "../i18n/i18n";

type Props = {
  appContext: AppContext;
};

const StationFixedRain = observer(({ appContext }: Props) => (
  <div className="grid grid-cols-2 gap-2.5">
    <div>
      <NumberDataAlone
        label={tSensor(
          STATION_MEASUREMENTS_DESC.EVENTRAIN.id,
          STATION_MEASUREMENTS_DESC.EVENTRAIN.label,
        )}
        value={appContext.cCtrl.stationData.data.eventrain}
        old={appContext.cCtrl.stationData.oldData}
        unit=""
        fix={STATION_MEASUREMENTS_DESC.EVENTRAIN.fix}
      />
    </div>
    <div>
      <NumberDataAlone
        label={tSensor(
          STATION_MEASUREMENTS_DESC.HOURLYRAIN.id,
          STATION_MEASUREMENTS_DESC.HOURLYRAIN.label,
        )}
        value={appContext.cCtrl.stationData.data.hourlyrain}
        old={appContext.cCtrl.stationData.oldData}
        unit=""
        fix={STATION_MEASUREMENTS_DESC.HOURLYRAIN.fix}
      />
    </div>
    <div>
      <NumberDataAlone
        label={tSensor(
          STATION_MEASUREMENTS_DESC.DAILYRAIN.id,
          STATION_MEASUREMENTS_DESC.DAILYRAIN.label,
        )}
        value={appContext.cCtrl.stationData.data.dailyrain}
        old={appContext.cCtrl.stationData.oldData}
        unit=""
        fix={STATION_MEASUREMENTS_DESC.DAILYRAIN.fix}
      />
    </div>
    <div>
      <NumberDataAlone
        label={tSensor(
          STATION_MEASUREMENTS_DESC.WEEKLYRAIN.id,
          STATION_MEASUREMENTS_DESC.WEEKLYRAIN.label,
        )}
        value={appContext.cCtrl.stationData.data.weeklyrain}
        old={appContext.cCtrl.stationData.oldData}
        unit=""
        fix={STATION_MEASUREMENTS_DESC.WEEKLYRAIN.fix}
      />
    </div>
    <div>
      <NumberDataAlone
        label={tSensor(
          STATION_MEASUREMENTS_DESC.MONTHLYRAIN.id,
          STATION_MEASUREMENTS_DESC.MONTHLYRAIN.label,
        )}
        value={appContext.cCtrl.stationData.data.monthlyrain}
        old={appContext.cCtrl.stationData.oldData}
        unit=""
        fix={STATION_MEASUREMENTS_DESC.MONTHLYRAIN.fix}
      />
    </div>
    <div>
      <NumberDataAlone
        label={tSensor(
          STATION_MEASUREMENTS_DESC.TOTALRAIN.id,
          STATION_MEASUREMENTS_DESC.TOTALRAIN.label,
        )}
        value={appContext.cCtrl.stationData.data.totalrain}
        old={appContext.cCtrl.stationData.oldData}
        unit=""
        fix={STATION_MEASUREMENTS_DESC.TOTALRAIN.fix}
      />
    </div>
  </div>
));

export default StationFixedRain;
