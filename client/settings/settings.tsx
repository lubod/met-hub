/* eslint-disable react/function-component-definition, jsx-a11y/label-has-associated-control, prefer-destructuring */
import React from "react";
import { observer } from "mobx-react";
import { AppContext } from "..";
import { Container } from "../misc/container";
import Heading from "../misc/heading";
import Myhr from "../misc/myhr";
import Header from "../header/header";
import { ManagedStation } from "./settingsData";
import { t } from "../i18n/i18n";

type Props = {
  appContext: AppContext;
  className?: string;
};

const Toggle = function Toggle({
  label,
  value,
  onChange,
}: {
  label: string;
  value: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex w-full items-center justify-between gap-4 py-1.5 text-sm">
      <span>{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={value}
        aria-label={label}
        onClick={() => onChange(!value)}
        className={`relative h-5 w-10 rounded-full transition-colors ${
          value ? "bg-cyan" : "bg-white/15"
        }`}
      >
        <span
          className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${
            value ? "left-5" : "left-0.5"
          }`}
        />
      </button>
    </div>
  );
};

const TextField = function TextField({
  label,
  value,
  onChange,
  type = "text",
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
}) {
  return (
    <label className="flex w-full flex-col gap-1 text-sm">
      <span className="opacity-70">{label}</span>
      <input
        type={type}
        className="glass-input w-full"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
};

const SectionTitle = ({ text }: { text: string }) => (
  <h2 className="text-base font-medium text-white/90">{text}</h2>
);

const AdminChip = observer(() => (
  <span className="rounded border border-yellow/40 bg-yellow/10 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-yellow">
    {t("settings.adminOnly")}
  </span>
));

const StationCard = observer(
  ({
    station,
    appContext,
    isAdmin,
  }: {
    station: ManagedStation;
    appContext: AppContext;
    isAdmin: boolean;
  }) => {
    const { settingsCtrl } = appContext;
    const [name, setName] = React.useState(station.place);
    const [email, setEmail] = React.useState("");
    const [confirmDelete, setConfirmDelete] = React.useState(false);
    const busy = settingsCtrl.data.saving === `station:${station.id}`;
    const accessBusy = settingsCtrl.data.saving === `access:${station.id}`;

    React.useEffect(() => {
      setName(station.place);
    }, [station.place]);

    const trimmedName = name.trim();
    const canSaveName =
      !busy && trimmedName !== "" && trimmedName !== station.place;

    return (
      <div className="flex flex-col gap-3 rounded-xl border border-white/10 bg-black/25 p-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs text-white/60">
              {station.id}
            </span>
            <span className="rounded border border-white/15 bg-white/5 px-2 py-0.5 text-xs text-white/75">
              {station.type}
            </span>
            <span
              className={`rounded px-2 py-0.5 text-xs font-medium ${
                station.public
                  ? "border border-green/40 bg-green/10 text-green"
                  : "border border-yellow/40 bg-yellow/10 text-yellow"
              }`}
            >
              {station.public
                ? t("settings.stationPublic")
                : t("settings.stationPrivate")}
            </span>
            {isAdmin &&
              station.owner !== appContext.authCtrl.authData.id &&
              station.ownerEmail !== "" && (
                <span className="text-xs text-white/55">
                  {t("settings.stationOwner", { email: station.ownerEmail })}
                </span>
              )}
          </div>

          {station.canDelete && (
            <div className="flex items-center gap-2">
              {confirmDelete ? (
                <>
                  <button
                    type="button"
                    className="rounded border border-red/50 bg-red/20 px-2.5 py-1 text-xs text-red hover:bg-red/30"
                    disabled={busy}
                    onClick={async () => {
                      const ok = await settingsCtrl.deleteStation(station.id);
                      if (ok) {
                        setConfirmDelete(false);
                        appContext.fetchCfg();
                      }
                    }}
                  >
                    {t("settings.deleteConfirm")}
                  </button>
                  <button
                    type="button"
                    className="btn-glass px-2.5 py-1 text-xs"
                    disabled={busy}
                    onClick={() => setConfirmDelete(false)}
                  >
                    {t("settings.deleteCancel")}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="btn-glass px-2.5 py-1 text-xs text-white/70 hover:text-red"
                  disabled={busy}
                  onClick={() => setConfirmDelete(true)}
                >
                  {t("settings.deleteStation")}
                </button>
              )}
            </div>
          )}
        </div>

        {confirmDelete && (
          <div className="text-xs text-white/55">{t("settings.deleteNote")}</div>
        )}

        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!canSaveName) return;
            const ok = await settingsCtrl.updateStation(station.id, {
              place: trimmedName,
            });
            if (ok) appContext.fetchCfg();
          }}
        >
          <input
            type="text"
            className="glass-input flex-1 min-w-[180px]"
            placeholder={t("settings.stationNamePlaceholder")}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <button
            type="submit"
            className="btn-glass px-3 py-1.5 text-xs disabled:opacity-40"
            disabled={!canSaveName}
          >
            {t("settings.saveName")}
          </button>
        </form>

        {station.id === "dom" ? (
          <div className="text-xs text-white/50">
            {t("settings.domAlwaysPrivate")}
          </div>
        ) : (
          <Toggle
            label={t("settings.publicToggle")}
            value={station.public}
            onChange={async (v) => {
              if (busy) return;
              const ok = await settingsCtrl.updateStation(station.id, {
                public: v,
              });
              if (ok) appContext.fetchCfg();
            }}
          />
        )}

        <div className="flex flex-col gap-2 border-t border-white/10 pt-2">
          <span className="text-xs font-medium text-white/70">
            {t("settings.sharedAccess")}
          </span>
          <span className="text-xs text-white/50">
            {station.public
              ? t("settings.sharedAccessPublicHint")
              : t("settings.sharedAccessPrivateHint")}
          </span>
          <div className="flex flex-wrap gap-1.5">
            {station.sharedWith.length === 0 ? (
              <span className="text-xs text-white/45">
                {t("settings.sharedAccessEmpty")}
              </span>
            ) : (
              station.sharedWith.map((em) => (
                <span
                  key={em}
                  className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-2.5 py-0.5 text-xs"
                >
                  <span>{em}</span>
                  <button
                    type="button"
                    aria-label={t("settings.revokeEmailAria", { email: em })}
                    className="text-white/55 hover:text-red"
                    disabled={accessBusy}
                    onClick={() => settingsCtrl.revokeAccess(station.id, em)}
                  >
                    ×
                  </button>
                </span>
              ))
            )}
          </div>
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              const trimmed = email.trim();
              if (!trimmed || accessBusy) return;
              const ok = await settingsCtrl.grantAccess(station.id, trimmed);
              if (ok) setEmail("");
            }}
          >
            <input
              type="email"
              className="glass-input flex-1 min-w-[200px]"
              placeholder={t("settings.shareEmailPlaceholder")}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <button
              type="submit"
              className="btn-glass px-3 py-1.5 text-xs disabled:opacity-40"
              disabled={accessBusy || email.trim() === ""}
            >
              {t("settings.shareAdd")}
            </button>
          </form>
        </div>
      </div>
    );
  },
);

const SettingsView = observer(({ appContext, className }: Props) => {
  const { settingsCtrl } = appContext;
  const data = settingsCtrl.data;
  const isAdmin = appContext.authCtrl.authData.isAdmin === true;
  const isAuth = appContext.authCtrl.authData.isAuth;

  React.useEffect(() => {
    if (!isAuth) return;
    settingsCtrl.loadStations();
    if (isAdmin) {
      settingsCtrl.load();
    } else {
      data.setLoaded(true);
    }
  }, [isAuth, isAdmin, settingsCtrl, data]);

  const containerClassName = `max-w-4xl mx-auto ${className ?? ""}`.trim();

  if (!isAuth) {
    return (
      <div className="max-w-7xl mx-auto px-3 py-3 flex flex-col gap-5">
        <div className="relative z-50">
          <Header appContext={appContext} />
        </div>
        <Container className={containerClassName}>
          <Heading>{t("settings.title")}</Heading>
          <Myhr />
          <p className="text-white/70 text-sm">{t("settings.signInNotice")}</p>
        </Container>
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto px-3 py-3 flex flex-col gap-5">
      <div className="relative z-50">
        <Header appContext={appContext} />
      </div>
      <Container className={containerClassName}>
      <div className="flex items-center justify-between">
        <Heading>{t("settings.title")}</Heading>
        <button
          type="button"
          className="btn-glass px-3 py-1.5 text-sm"
          onClick={() => appContext.authCtrl.authData.setLocation("/")}
        >
          {t("settings.back")}
        </button>
      </div>
      {data.error !== "" && (
        <div className="text-red text-sm">{data.error}</div>
      )}
      <Myhr />

      {/* Stations & access management */}
      <SectionTitle text={t("settings.stationsTitle")} />
      <p className="text-white/60 text-sm">{t("settings.stationsSubtitle")}</p>
      {data.stationError !== "" && (
        <div className="mt-2 text-red text-sm">{data.stationError}</div>
      )}
      {data.stationsLoading ? (
        <div className="mt-2 text-sm text-light/60">{t("settings.loading")}</div>
      ) : data.stations.length === 0 ? (
        <div className="mt-2 text-sm text-white/50">
          {t("settings.stationsEmpty")}
        </div>
      ) : (
        <div className="mt-3 flex flex-col gap-3">
          {data.stations.map((st) => (
            <StationCard
              key={st.id}
              station={st}
              appContext={appContext}
              isAdmin={isAdmin}
            />
          ))}
        </div>
      )}
      <Myhr />

      {/* MQTT credentials — self-service for every signed-in user */}
      <SectionTitle text={t("settings.mqttTitle")} />
      <p className="text-white/60 text-sm">{t("settings.mqttSubtitle")}</p>
      {data.creds == null ? (
        <button
          type="button"
          className="btn-glass mt-2 px-3 py-1.5 text-sm"
          disabled={data.saving === "creds"}
          onClick={() => settingsCtrl.generateCredentials()}
        >
          {data.saving === "creds"
            ? t("settings.generating")
            : t("settings.generateCreds")}
        </button>
      ) : (
        <div className="mt-2 flex flex-col gap-2 rounded-xl border border-white/10 bg-black/30 p-4 text-sm break-all">
          <div>
            <span className="opacity-60">{t("settings.broker")} </span>
            <span className="font-mono">{data.creds.brokerUrl}</span>
          </div>
          <div>
            <span className="opacity-60">{t("settings.username")} </span>
            <span className="font-mono">{data.creds.username}</span>
          </div>
          <div>
            <span className="opacity-60">{t("settings.password")} </span>
            <span className="font-mono">{data.creds.password}</span>
            <span className="ml-2 opacity-50">{t("settings.shownOnce")}</span>
          </div>
          <div>
            <span className="opacity-60">
              {t("settings.discoveryPrefix")}{" "}
            </span>
            <span className="font-mono">{data.creds.discoveryPrefix}</span>
          </div>
          <div className="flex gap-2 pt-1">
            <button
              type="button"
              className="btn-glass px-3 py-1 text-xs"
              onClick={() => settingsCtrl.generateCredentials()}
            >
              {t("settings.regenerate")}
            </button>
            <button
              type="button"
              className="btn-glass px-3 py-1 text-xs"
              onClick={() => settingsCtrl.revokeCredentials()}
            >
              {t("settings.revoke")}
            </button>
          </div>
        </div>
      )}
      <Myhr />

      {/* Admin sections — visible to everyone, editable by admins only */}
      <>
        {!data.loaded && data.loading && (
          <div className="text-light/60">{t("settings.loading")}</div>
        )}
        {data.loaded && (
          <>
            {/* MQTT */}
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <SectionTitle text={t("settings.mqttBrokerTitle")} />
                <AdminChip />
              </div>
              {isAdmin && (
                <button
                  type="button"
                  className="btn-glass px-3 py-1.5 text-sm"
                  disabled={data.saving === "mqtt"}
                  onClick={() => settingsCtrl.save("mqtt")}
                >
                  {data.saving === "mqtt"
                    ? t("settings.saving")
                    : t("settings.saveMqtt")}
                </button>
              )}
            </div>
            {isAdmin ? (
              <div className="flex flex-col gap-1">
                <Toggle
                  label={t("settings.mqttEnabled")}
                  value={data.mqtt.enabled}
                  onChange={(v) => data.setMqtt({ ...data.mqtt, enabled: v })}
                />
                <Toggle
                  label={t("settings.haDiscovery")}
                  value={data.mqtt.haDiscovery}
                  onChange={(v) =>
                    data.setMqtt({ ...data.mqtt, haDiscovery: v })
                  }
                />
                <TextField
                  label={t("settings.topicBase")}
                  value={data.mqtt.topicBase}
                  onChange={(v) => data.setMqtt({ ...data.mqtt, topicBase: v })}
                />
                <div className="text-xs opacity-50">
                  {t("settings.connectedClients", {
                    count: data.runtime.mqttClients,
                  })}
                </div>
              </div>
            ) : (
              <div className="rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-sm text-light/50">
                {t("settings.adminOnlyNotice")}
              </div>
            )}
            <Myhr />

            {/* Retention */}
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <SectionTitle text={t("settings.retentionTitle")} />
                <AdminChip />
              </div>
              {isAdmin && (
                <button
                  type="button"
                  className="btn-glass px-3 py-1.5 text-sm"
                  disabled={data.saving === "retention"}
                  onClick={() => settingsCtrl.save("retention")}
                >
                  {data.saving === "retention"
                    ? t("settings.saving")
                    : t("settings.saveRetention")}
                </button>
              )}
            </div>
            {isAdmin ? (
              <div className="flex flex-col gap-1">
                <Toggle
                  label={t("settings.retentionEnabled")}
                  value={data.retention.enabled}
                  onChange={(v) =>
                    data.setRetention({ ...data.retention, enabled: v })
                  }
                />
                {!data.retention.enabled && (
                  <div className="text-xs opacity-50">
                    {t("settings.retentionOff")}
                  </div>
                )}
                {data.retention.enabled && (
                  <>
                    <TextField
                      label={t("settings.retentionDays")}
                      type="number"
                      value={String(data.retention.days)}
                      onChange={(v) =>
                        data.setRetention({
                          ...data.retention,
                          days: Number(v),
                        })
                      }
                    />
                    <TextField
                      label={t("settings.retentionHour")}
                      type="number"
                      value={String(data.retention.hour)}
                      onChange={(v) =>
                        data.setRetention({
                          ...data.retention,
                          hour: Number(v),
                        })
                      }
                    />
                  </>
                )}
                <div className="text-xs opacity-50">
                  {t("settings.lastRun", {
                    val: data.runtime.retentionLastRun ?? t("settings.never"),
                  })}
                  {data.report !== "" ? ` — ${data.report}` : ""}
                </div>
                <button
                  type="button"
                  className="btn-glass mt-1 w-fit px-3 py-1.5 text-sm"
                  disabled={data.saving === "retention-run"}
                  onClick={() => settingsCtrl.runRetention()}
                >
                  {data.saving === "retention-run"
                    ? t("settings.running")
                    : t("settings.runNow")}
                </button>
              </div>
            ) : (
              <div className="rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-sm text-light/50">
                {t("settings.adminOnlyNotice")}
              </div>
            )}
            <Myhr />

            {/* Cloud bridge */}
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <SectionTitle text={t("settings.bridgeTitle")} />
                <AdminChip />
              </div>
              {isAdmin && (
                <button
                  type="button"
                  className="btn-glass px-3 py-1.5 text-sm"
                  disabled={data.saving === "bridge"}
                  onClick={() => settingsCtrl.save("bridge")}
                >
                  {data.saving === "bridge"
                    ? t("settings.saving")
                    : t("settings.saveBridge")}
                </button>
              )}
            </div>
            {isAdmin ? (
              <div className="flex flex-col gap-1">
                <Toggle
                  label={t("settings.autoClaim")}
                  value={data.bridge.autoClaim}
                  onChange={(v) =>
                    data.setBridge({ ...data.bridge, autoClaim: v })
                  }
                />
                <TextField
                  label={t("settings.autoClaimCap")}
                  type="number"
                  value={String(data.bridge.autoClaimMaxPerDay)}
                  onChange={(v) =>
                    data.setBridge({
                      ...data.bridge,
                      autoClaimMaxPerDay: Number(v),
                    })
                  }
                />
                <Toggle
                  label={t("settings.forwardUpstream")}
                  value={data.bridge.forwardUpstream}
                  onChange={(v) =>
                    data.setBridge({ ...data.bridge, forwardUpstream: v })
                  }
                />
                <TextField
                  label={t("settings.upstreamWu")}
                  value={data.bridge.upstreamWuUrl}
                  onChange={(v) =>
                    data.setBridge({ ...data.bridge, upstreamWuUrl: v })
                  }
                />
                <TextField
                  label={t("settings.upstreamEcowitt")}
                  value={data.bridge.upstreamEcowittUrl}
                  onChange={(v) =>
                    data.setBridge({ ...data.bridge, upstreamEcowittUrl: v })
                  }
                />
              </div>
            ) : (
              <div className="rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-sm text-light/50">
                {t("settings.adminOnlyNotice")}
              </div>
            )}
          </>
        )}
      </>
      </Container>
    </div>
  );
});

export default SettingsView;
