import { Dialog, Transition } from "@headlessui/react";
import { observer } from "mobx-react";
import { Fragment, useState } from "react";
import type { AppContext } from "../appContext";
import { AllStationsCfgClient } from "../common/allStationsCfgClient";
import { StationType } from "../common/stationType";
import Myhr from "../misc/myhr";
import { t } from "../i18n/i18n";

type Props = {
  appContext: AppContext;
};

const HeaderModal = observer(({ appContext }: Props) => {
  const [lat, setLat] = useState("");
  const [lon, setLon] = useState("");
  const [place, setPlace] = useState("");
  const [type, setType] = useState<StationType>(StationType.GoGenMe3900);
  const [passkey, setPasskey] = useState("");
  const [isPublic, setIsPublic] = useState(true);
  const [error, setError] = useState("");
  const [step2, setStep2] = useState(false);
  const [id, setId] = useState("");
  const [submitting, setSubmitting] = useState(false);

  function close() {
    appContext.headerCtrl.headerData.setShowModal(false);
    // Fresh form on next open; no stale step-2 instructions or passkeys.
    setLat("");
    setLon("");
    setPlace("");
    setType(StationType.GoGenMe3900);
    setPasskey("");
    setIsPublic(true);
    setError("");
    setStep2(false);
    setId("");
    setSubmitting(false);
  }

  async function submit(e: any) {
    e.preventDefault();
    if (submitting) return;
    const trimmedPasskey = passkey.trim();
    if (trimmedPasskey.length < 12 || trimmedPasskey === "dummy") {
      setError(t("modal.passkeyRequired"));
      return;
    }
    setSubmitting(true);
    try {
      const res = await appContext.headerCtrl.addStation({
        lat: parseFloat(lat),
        lon: parseFloat(lon),
        type,
        place,
        passkey: trimmedPasskey,
        public: isPublic,
      });
      setError(res.err);
      if (res.id !== "") {
        // Refresh the station-selector options without switching selection.
        const cfg = await AllStationsCfgClient.fetchAllStationsCfg();
        appContext.headerCtrl.setAllStations(cfg);
        setStep2(true);
        setId(res.id);
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Transition
      appear
      show={appContext.headerCtrl.headerData.showModal}
      as={Fragment}
    >
      <Dialog as="div" className="relative z-[100] text-light" onClose={close}>
        <div className="fixed inset-0 bg-black/70 backdrop-blur-xs max-h-screen overflow-auto">
          <div className="flex flex-row justify-center p-4 text-center">
            <Dialog.Panel className="glass transform rounded-2xl p-6 text-left align-middle shadow-xl transition-all max-w-2xl w-full">
              <Dialog.Title as="div" className="text-lg text-light">
                {t("modal.title")}
              </Dialog.Title>
              <div className="flex flex-col gap-4">
                <div className="flex flex-row gap-4">
                  <div className="">{t("modal.step1")}</div>
                  <div className="text-red">{error}</div>
                </div>

                <form>
                  <div className="flex flex-col gap-4">
                    <div className="flex flex-col md:flex-row gap-4">
                      <div className="flex flex-col basis-1/2">
                        <label htmlFor="lat">{t("modal.latitude")}</label>
                        <input
                          type="text"
                          id="lat"
                          name="lat"
                          className="glass-input w-full"
                          value={lat}
                          onChange={(e) => setLat(e.target.value)}
                        />
                      </div>
                      <div className="flex flex-col basis-1/2">
                        <label htmlFor="lon">{t("modal.longitude")}</label>
                        <input
                          type="text"
                          id="lon"
                          name="lon"
                          className="glass-input w-full"
                          value={lon}
                          onChange={(e) => setLon(e.target.value)}
                        />
                      </div>
                    </div>
                    <div className="flex flex-col md:flex-row gap-4">
                      <div className="flex flex-col basis-1/2">
                        <label htmlFor="place">{t("modal.place")}</label>
                        <input
                          type="text"
                          id="place"
                          name="place"
                          className="glass-input w-full"
                          value={place}
                          onChange={(e) => setPlace(e.target.value)}
                        />
                      </div>
                      <div className="flex flex-col basis-1/2">
                        <label htmlFor="type">{t("modal.type")}</label>
                        <select
                          id="type"
                          name="type"
                          className="glass-select w-full"
                          value={type}
                          onChange={(e) =>
                            setType(e.target.value as StationType)
                          }
                        >
                          <option value={StationType.GoGenMe3900}>
                            {t("modal.typeGoGen")}
                          </option>
                          <option value={StationType.WU}>
                            {t("modal.typeWU")}
                          </option>
                          <option value={StationType.Ecowitt}>
                            {t("modal.typeEcowitt")}
                          </option>
                          <option value={StationType.Json}>
                            {t("modal.typeJson")}
                          </option>
                        </select>
                      </div>
                    </div>
                    <div className="flex flex-col gap-1">
                      <label htmlFor="passkey">{t("modal.passkeyLabel")}</label>
                      <input
                        type="text"
                        id="passkey"
                        name="passkey"
                        placeholder={t("modal.passkeyPlaceholder")}
                        className="glass-input w-full"
                        value={passkey}
                        onChange={(e) => setPasskey(e.target.value)}
                      />
                    </div>
                    <label className="flex items-center gap-2 text-sm text-light/85 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={isPublic}
                        onChange={(e) => setIsPublic(e.target.checked)}
                        className="accent-cyan"
                      />
                      <span>{t("modal.publicLabel")}</span>
                    </label>
                    <div className="flex flex-row gap-4">
                      <button
                        type="button"
                        className="btn-glass"
                        onClick={close}
                      >
                        {t("modal.cancel")}
                      </button>
                      <button
                        type="button"
                        className="btn-glass"
                        disabled={submitting}
                        onClick={(e) => submit(e)}
                      >
                        {submitting ? t("modal.submitting") : t("modal.submit")}
                      </button>
                    </div>
                  </div>
                </form>

                {step2 && (
                  <>
                    <Myhr />
                    <div className="flex flex-col md:flex-row gap-4">
                      <div className="flex flex-col md:basis-1/2 gap-4">
                        <div className="">{t("modal.step2")}</div>
                        <div>{t("modal.created", { id })}</div>
                        {type === StationType.GoGenMe3900 && (
                          <div>
                            <div>{t("modal.gogenIntro")}</div>
                            <ol className="mt-2 text-sm space-y-1 list-decimal list-inside">
                              <li>{t("modal.gogenStep1")}</li>
                              <li>{t("modal.gogenStep2")}</li>
                              <li>{t("modal.gogenStep3")}</li>
                              <li>{t("modal.gogenStep4")}</li>
                              <li>{t("modal.gogenStep5")}</li>
                              <li>{t("modal.gogenStep6")}</li>
                              <li>{t("modal.gogenStep7", { id })}</li>
                              <li>{t("modal.gogenStep8")}</li>
                              <li>{t("modal.gogenStep9")}</li>
                              <li>{t("modal.gogenStep10")}</li>
                            </ol>
                          </div>
                        )}

                        {type === StationType.Ecowitt && (
                          <div>
                            <div>{t("modal.ecowittIntro")}</div>
                            <ul className="mt-2 text-sm space-y-1 text-light/90 list-disc list-inside">
                              <li className="pl-2">Protocol: Ecowitt</li>
                              <li className="pl-2">Server: www.met-hub.com</li>
                              <li className="pl-2">Path: /data/report</li>
                              <li className="pl-2">
                                PASSKEY: {passkey || t("modal.yourPasskey")}
                              </li>
                              <li className="pl-2">Port: 80</li>
                            </ul>
                          </div>
                        )}

                        {type === StationType.WU && (
                          <div>
                            <div>{t("modal.wuIntro")}</div>
                            <ul className="mt-2 text-sm space-y-1 text-light/90 list-disc list-inside">
                              <li className="pl-2">Protocol: Wunderground</li>
                              <li className="pl-2">Server: www.met-hub.com</li>
                              <li className="pl-2">
                                Path: /weatherstation/updateweatherstation.php
                              </li>
                              <li className="pl-2">
                                Station ID: {passkey || t("modal.yourPasskey")}
                              </li>
                              <li className="pl-2">Port: 80</li>
                            </ul>
                          </div>
                        )}

                        {type === StationType.Json && (
                          <div>
                            <div>{t("modal.jsonIntro")}</div>
                            <div className="mt-2 text-sm space-y-2 bg-black/40 p-3 rounded-lg border border-white/10 font-mono break-all">
                              <p className="text-cyan">
                                POST http://www.met-hub.com/api/ingest/{id}
                              </p>
                              <p className="text-yellow">
                                Headers: {"{"} &quot;x-passkey&quot;: &quot;
                                {passkey || t("modal.yourPasskey")}&quot; {"}"}
                              </p>
                              <p className="text-xs text-light/70 mt-1">
                                {t("modal.jsonPayload")}
                              </p>
                            </div>
                          </div>
                        )}

                        <button
                          type="button"
                          className="btn-glass mt-4"
                          onClick={close}
                        >
                          {t("modal.done")}
                        </button>
                      </div>
                      <div className="flex flex-col md:basis-1/2 place-items-center">
                        <img src="station-setup.jpg" alt="" width={230} />
                      </div>
                    </div>
                  </>
                )}
              </div>
            </Dialog.Panel>
          </div>
        </div>
      </Dialog>
    </Transition>
  );
});

export default HeaderModal;
