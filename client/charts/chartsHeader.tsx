import React from "react";
import { observer } from "mobx-react";
import { LoadImg } from "../misc/loadImg";
import Text from "../misc/text";
import { AppContext } from "..";
import ChartsRangeList from "./chartsRangeList";
import { t } from "../i18n/i18n";

type Props = {
  appContext: AppContext;
};

const ChartsHeader = observer(({ appContext }: Props) => (
  <div className="flex flex-col gap-4">
    <div className="flex flex-row justify-between">
      <Text>{t("charts.historicalData")}</Text>
      <button
        type="button"
        aria-label={t("header.reload")}
        onClick={() => {
          appContext.chartsCtrl.chartsData.setPage(0);
          appContext.chartsCtrl.reload();
        }}
      >
        <LoadImg
          rotate={appContext.chartsCtrl.chartsData.loading}
          src="icons8-refresh-25.svg"
          alt=""
        />
      </button>
    </div>
    <div className="flex flex-row justify-between py-2">
      <button
        className="btn-glass"
        type="button"
        onClick={() => {
          appContext.chartsCtrl.chartsData.setPage(
            appContext.chartsCtrl.chartsData.page - 1,
          );
          appContext.chartsCtrl.reload();
        }}
      >
        {t("charts.prev")}
      </button>
      <ChartsRangeList chartsCtrl={appContext.chartsCtrl} />
      <button
        className="btn-glass"
        type="button"
        onClick={() => {
          appContext.chartsCtrl.chartsData.setPage(
            appContext.chartsCtrl.chartsData.page < 0
              ? appContext.chartsCtrl.chartsData.page + 1
              : 0,
          );
          appContext.chartsCtrl.reload();
        }}
      >
        {t("charts.next")}
      </button>
    </div>
  </div>
));

export default ChartsHeader;
