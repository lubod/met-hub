import { DOM_PASSKEY, Req, utc } from "./harness";

/** What every supported device sends, in its own protocol. Values are typical readings. */
export const gogen = (d: Date, over: Record<string, string> = {}): Record<string, string> => ({
  PASSKEY: "GOGEN-PASSKEY-1", stationtype: "EasyWeatherV1.5.2", dateutc: utc(d), tempinf: "74.1", humidityin: "62",
  baromrelin: "30.189", baromabsin: "29.442", tempf: "71.4", humidity: "72", winddir: "69", windspeedmph: "0.4",
  windgustmph: "1.1", maxdailygust: "3.4", rainratein: "0.000", eventrainin: "0.000", hourlyrainin: "0.000",
  dailyrainin: "0.120", weeklyrainin: "0.201", monthlyrainin: "0.201", totalrainin: "0.201", solarradiation: "19.45",
  uv: "0", wh65batt: "0", freq: "868M", model: "WS2900_V2.01.10", ...over,
});

export const garni = (date: string, over: Record<string, string> = {}): Record<string, string> => ({
  ID: "GARNI-PASSKEY-1", PASSWORD: "x", action: "updateraww", realtime: "1", rtfreq: "5", dateutc: date, baromin: "29.94",
  tempf: "23.5", dewptf: "17.5", humidity: "71", windspeedmph: "10.0", windgustmph: "14.2", winddir: "306", rainin: "0.0",
  dailyrainin: "0.04", solarradiation: "0.39", UV: "0.0", indoortempf: "72.8", indoorhumidity: "69", ...over,
});

export const ecowitt = (d: Date, over: Record<string, string> = {}): Record<string, string> => ({
  PASSKEY: "ECOWITT-PASSKEY", stationtype: "GW2000A_V3", dateutc: utc(d), tempinc: "21.34", humidityin: "45", baromrelhpa: "1013.25",
  baromabshpa: "989.16", tempc: "-2.25", humidity: "88", winddir: "181", windspeedkmh: "12.65", windgustkmh: "20.15",
  maxdailygustkmh: "33.3", solarradiation: "120.5", uv: "1", rainratemm: "0.35", eventrainmm: "1.25", hourlyrainmm: "0.45",
  dailyrainmm: "2.55", weeklyrainmm: "7.15", monthlyrainmm: "20.05", totalrainmm: "320.45", ...over,
});

export const json = (d: Date, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  dateutc: d.toISOString(), temp: 28.44, humidity: 61, tempin: 22.5, humidityin: 50, pressurerel: 1012.3, pressureabs: 990.1,
  windspeed: 3.2, windgust: 8.85, winddir: 12, solarradiation: 640, uv: 6, rainrate: 0, dailyrain: 0.2, ...over,
});

const room = (temp: number, kuri: number) => ({ temp, req: 0, reqall: 22.5, useroffset: 0, maxoffset: 12, kuri, low: 0, leto: 0 });
export const dom = (d: Date, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  timestamp: d.toISOString(), vonku: { temp: -3.4, humidity: 81.5, rain: 0 }, tarif: { tarif: 1 },
  obyvacka_vzduch: room(22.4, 1), obyvacka_podlaha: room(26.1, 1), pracovna_vzduch: room(21.1, 0), pracovna_podlaha: room(23.3, 0),
  spalna_vzduch: room(20.4, 0), spalna_podlaha: room(22, 0), chalani_vzduch: room(21.9, 1), chalani_podlaha: room(25.5, 1),
  petra_vzduch: room(21.7, 0), petra_podlaha: room(24.2, 0), zadverie_vzduch: room(19.1, 0), zadverie_podlaha: room(20.2, 0),
  kupelna_dole: room(24.6, 1), kupelna_hore: room(24.9, 0), satna_vzduch: room(18.8, 0), satna_podlaha: room(19.9, 0), ...over,
});

/** The same devices as complete requests. */
export const send = {
  gogen: (d: Date, over = {}): [string, Req] => ["/setData", { form: gogen(d, over) }],
  garni: (date: string, over = {}): [string, Req] => [`/weatherstation/updateweatherstation.php?${new URLSearchParams(garni(date, over))}`, {}],
  ecowitt: (d: Date, over = {}): [string, Req] => ["/data/report", { form: ecowitt(d, over) }],
  json: (d: Date, over = {}): [string, Req] => ["/api/ingest/json0001", { json: json(d, over), headers: { "x-passkey": "JSON-PASSKEY-01" } }],
  dom: (d: Date, over = {}): [string, Req] => ["/setDomData", { json: dom(d, over), headers: { "x-passkey": DOM_PASSKEY } }],
};
