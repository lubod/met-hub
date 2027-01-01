import { action, makeObservable, observable } from "mobx";

export type Lang = "sk" | "en";

const LANG_STORAGE_KEY = "met_hub_lang";

export const translations = {
  en: {
    // Header & Auth Menu
    "header.currentTime": "Current time",
    "header.poweredBy": "Powered by",
    "header.addNewStation": "Add new station",
    "header.settings": "Settings",
    "header.logout": "Logout",
    "header.language": "Language",
    "header.reload": "Reload",

    // Add Station Modal
    "modal.title": "Add new station",
    "modal.step1": "Step 1:",
    "modal.step2": "Step 2:",
    "modal.latitude": "Latitude",
    "modal.longitude": "Longitude",
    "modal.place": "Place",
    "modal.type": "Type",
    "modal.typeGoGen": "GoGen Me 3900",
    "modal.typeWU": "Weather Underground",
    "modal.typeEcowitt": "Ecowitt (Custom Server)",
    "modal.typeJson": "JSON Ingestion",
    "modal.passkeyLabel": "Upload Passkey (Required, min. 12 characters)",
    "modal.passkeyPlaceholder":
      "Enter a secure, unique upload passkey (min. 12 chars)",
    "modal.passkeyRequired":
      "A passkey of at least 12 characters (not 'dummy') is required.",
    "modal.cancel": "Cancel",
    "modal.submit": "Submit",
    "modal.submitting": "Submitting…",
    "modal.done": "Done",
    "modal.created": "New station was created with station_id={id}",
    "modal.gogenIntro":
      "Follow these steps to configure data upload from your station to www.met-hub.com:",
    "modal.gogenStep1": "Open WS View application on your phone/tablet",
    "modal.gogenStep2": "Choose your device",
    "modal.gogenStep3": "Go to customized data upload",
    "modal.gogenStep4": "Customized: Enable",
    "modal.gogenStep5": "Protocol type same as: Ecowitt",
    "modal.gogenStep6": "Server IP / Hostname: www.met-hub.com",
    "modal.gogenStep7": "Path: /setData/{id}",
    "modal.gogenStep8": "Port: 80",
    "modal.gogenStep9": "Upload interval: 16 Seconds",
    "modal.gogenStep10": "Save & Finish",
    "modal.ecowittIntro":
      "Configure customized Ecowitt upload to www.met-hub.com:",
    "modal.wuIntro":
      "Configure customized Weather Underground upload to www.met-hub.com:",
    "modal.jsonIntro": "Send HTTP POST requests to the ingestion endpoint:",
    "modal.jsonPayload":
      "Payload format: JSON containing metric values (temp, humidity, windspeed, rainrate, pressurerel, etc.)",
    "modal.yourPasskey": "(your-passkey)",
    "modal.publicLabel": "Public station (visible to everyone)",

    // About & Login
    "about.description1":
      "This is a free site for non-professional meteorological stations based on open-source project",
    "about.currentlySee": "Currently you can see data from:",
    "about.signInHint":
      "Sign in via the top-right header to manage your stations and view comprehensive historical analytics.",
    "about.signInFailed": "Sign-in failed: {msg}",
    "about.signInFailedRetry": "Sign-in failed. Please try again.",
    "about.loginError": "Login failed ({status})",

    // Weather Station
    "station.currentData": "CURRENT DATA",
    "station.dataDate": "Data date",
    "station.dataTime": "Data time",
    "station.conditions": "CONDITIONS",
    "station.outdoor": "Outdoor",
    "station.indoor": "Indoor",
    "station.outdoorTemp": "Outdoor Temperature",
    "station.indoorTemp": "Indoor Temperature",
    "station.past1h": "Past 1h",
    "station.feelsLike": "Feels like:",
    "station.dewPoint": "Dew point:",
    "station.indoorHumidity": "Indoor humidity:",
    "station.grassWatering": "Grass Watering (ET₀)",
    "station.todaysNeed": "Today's need:",
    "station.et0Summary": "ET₀ {et0} mm − Rain {rain} mm (24h)",
    "station.et0Computing": "Computing grass evapotranspiration…",
    "station.statusLoading": "Loading",
    "station.statusHoldToday": "Hold today",
    "station.statusWaterNow": "Water now",
    "station.statusLightWatering": "Light watering",
    "station.statusSkipRain": "Skip — enough rain",
    "station.rainMm": "RAIN (mm)",
    "station.fixed": "Fixed",
    "station.floating": "Floating",
    "station.interval1h": "1 hour",
    "station.interval3h": "3 hour",
    "station.interval6h": "6 hour",
    "station.interval12h": "12 hour",
    "station.interval1d": "1 day",
    "station.interval3d": "3 days",
    "station.interval1w": "1 week",
    "station.interval4w": "4 weeks",
    "station.interval1y": "1 year",

    // Forecast
    "forecast.title": "METEO FORECAST",
    "forecast.source": "NORWEGIAN METEO",
    "forecast.refresh": "Refresh",
    "forecast.sunrise": "Sunrise",
    "forecast.sunset": "Sunset",
    "forecast.step24h": "24 hours",
    "forecast.step6h": "6 hours",
    "forecast.step1h": "1 hour",
    "forecast.tempCurve": "Temperature Curve",
    "forecast.rainMm": "Rain (mm)",
    "forecast.cloudsPct": "Clouds (%)",
    "forecast.windSpeedKmh": "Wind Speed (km/h)",
    "forecast.creditLabel": "Data & icons source:",
    "forecast.creditName": "Norwegian Meteorological Institute",

    // Charts
    "charts.historicalData": "HISTORICAL DATA",
    "charts.location": "Location",
    "charts.prev": "Prev",
    "charts.next": "Next",
    "charts.selectSensor": "Select Sensor",
    "charts.min": "Min",
    "charts.avg": "Avg",
    "charts.max": "Max",
    "charts.first": "First",
    "charts.last": "Last",
    "charts.page": "Page",
    "charts.rangeSuffix": "Range",
    "charts.heatingState": "Heating State",
    "charts.targetSetpoint": "Target Setpoint",
    "charts.indoorPrefix": "Indoor",
    "charts.rainfallAmount": "Rainfall Amount",
    "charts.windDirection": "Wind Direction",
    "charts.grassEt0": "Grass ET₀ (Evapotranspiration)",
    "charts.rainfall": "Rainfall",
    "charts.et0Bar": "ET0",
    "charts.rainBar": "Rain",
    "charts.range3h": "3 hours",
    "charts.range6h": "6 hours",
    "charts.range12h": "12 hours",

    // Dom / Heating
    "dom.heatingEnergy": "HEATING & ENERGY",
    "dom.ratings": "Ratings",
    "dom.ratingsTooltip": "Configure room heating power (kW)",
    "dom.activeLoad": "Active Load",
    "dom.staleData": "Stale data",
    "dom.circuitsActive": "{active} of 10 circuits active ({cap} kW cap)",
    "dom.consumption": "Consumption",
    "dom.runtime": "Runtime: {time}",
    "dom.heatingRuntime": "Heating runtime",
    "dom.electricityRate": "Electricity Rate",
    "dom.openTariffChart": "Open tariff history chart",
    "dom.ntLow": "NT (Low)",
    "dom.vtHigh": "VT (High)",
    "dom.cheaperRate": "Cheaper night rate",
    "dom.standardRate": "Standard day rate",
    "dom.waitingForData": "Waiting for data",
    "dom.heatedArea": "Heated Area",
    "dom.totalArea": "({area} m² total)",
    "dom.capacitySummary": "{kw} kW • {density} W/m² ({watts} W)",
    "dom.capacityTooltip":
      "Installed capacity: {kw} kW ({watts} W) • {density} W/m²\n• Heating foils (8 rooms): {foilArea} m² ({foilKw} kW • ~{foilDensity} W/m²)\n• Heating mats (2 bathrooms): {matArea} m² ({matKw} kW • ~{matDensity} W/m²)",
    "dom.history": "History:",
    "dom.today": "Today",
    "dom.yesterday": "Yesterday",
    "dom.heatedRooms": "HEATED ROOMS",
    "dom.down": "DOWN",
    "dom.up": "UP",
    "dom.all10": "All (10)",
    "dom.showAll10": "Show all 10 rooms",
    "dom.toggleDownUp": "Toggle between Downstairs and Upstairs",
    "dom.downstairs": "Downstairs",
    "dom.upstairs": "Upstairs",
    "dom.downstairsRooms": "Downstairs (4 rooms)",
    "dom.upstairsRooms": "Upstairs (6 rooms)",
    "dom.colAir": "Air (°C)",
    "dom.colFloor": "Floor (°C)",
    "dom.colTarget": "Target (°C)",
    "dom.colActive": "Active (kW)",
    "dom.air": "Air",
    "dom.floor": "Floor",
    "dom.req": "Req",
    "dom.power": "Power",
    "dom.summer": "Summer",
    "dom.summerTooltip": "Summer mode (heating season off)",
    "dom.eco": "Eco",
    "dom.ecoTooltip": "Low tariff / Eco setback active",
    "dom.hslTooltip":
      "HSL flags: {code} (H = Heating, S = Summer, L = Low/Eco)",
    "dom.hslHeatOn": "H = 1: Heating active",
    "dom.hslHeatOff": "H = 0: Heating off",
    "dom.hslSummerOn": "S = 1: Summer mode active (heating off)",
    "dom.hslSummerOff": "S = 0: Winter/heating season",
    "dom.hslLowOn": "L = 1: Low / Eco setback active",
    "dom.hslLowOff": "L = 0: Normal target temperature",
    "dom.hslUnknown": "{flag} = –: No data",
    "dom.mat": "Mat",
    "dom.foil": "Foil",
    "dom.heatingMat": "Heating mat",
    "dom.heatingFoil": "Heating foil",
    "dom.roomTooltipMatFoil":
      "Room: {area} m² • {type}: {heatedArea} m² ({density} W/m² @ {watts} W)",
    "dom.roomTooltipSimple": "Room: {area} m² ({density} W/m²)",
    "dom.heatingTechMatTooltip":
      "Heating mat (bathroom): {heatedArea} m² • {density} W/m²",
    "dom.heatingTechFoilTooltip":
      "Heating foil: {heatedArea} m² • {density} W/m²",
    "dom.heatingActiveTooltip": "Heating active: drawing {kw} kW ({watts} W)",
    "dom.heatingIdleTooltip": "Idle ({kw} kW / {watts} W rated capacity)",
    "dom.kwhTooltip":
      "Period consumption: {kwh} kWh ({runtime} runtime at {watts} W)",
    "dom.modalTitle": "Electric Heating Power Settings",
    "dom.modalDesc":
      "Configure installed electric heating cable power (kW) for each room. Power density and consumption calculations will automatically adjust.",
    "dom.totalCapacity": "Total Capacity ({area} m² heat • {density} W/m²):",
    "dom.foilsLine": "Foils (8 rooms): {area} m² ({kw} kW • ~{density} W/m²)",
    "dom.matsLine": "Mats (2 bathrooms): {area} m² ({kw} kW • ~{density} W/m²)",
    "dom.resetDefaults": "Reset Defaults",
    "dom.cancel": "Cancel",
    "dom.save": "Save",
    "dom.room.living_room": "LIVING ROOM",
    "dom.room.guest_room": "GUEST ROOM",
    "dom.room.entry_hall": "ENTRY HALL",
    "dom.room.bath_down": "BATHROOM DOWN",
    "dom.room.bed_room": "BED ROOM",
    "dom.room.boys_room": "BOYS",
    "dom.room.petra_room": "PETRA",
    "dom.room.bath_up": "BATHROOM UP",
    "dom.room.wardrobe": "WARDROBE",
    "dom.room.hall_up": "HALL UP",

    // Settings
    "settings.title": "Settings",
    "settings.signInNotice": "Sign in to manage station settings.",
    "settings.back": "← Back",
    "settings.loading": "Loading…",
    "settings.adminOnly": "admin only",
    "settings.adminOnlyNotice":
      "This section is available to administrators only.",
    "settings.saving": "Saving…",
    "settings.retentionTitle": "Data retention",
    "settings.saveRetention": "Save retention",
    "settings.retentionEnabled": "Data retention enabled (deletes old rows)",
    "settings.retentionOff": "Off — nothing is ever deleted.",
    "settings.retentionDays": "Keep history (days, min 400)",
    "settings.retentionHour": "Run at hour (UTC, 0-23)",
    "settings.lastRun": "Last run: {val}",
    "settings.never": "never",
    "settings.running": "Running…",
    "settings.runNow": "Run now",
    "settings.bridgeTitle": "Cloud bridge (intercept & relay)",
    "settings.saveBridge": "Save bridge",
    "settings.autoClaim":
      "Auto-claim unknown stations from intercepted traffic",
    "settings.autoClaimCap": "Auto-claim cap per day (per IP)",
    "settings.forwardUpstream": "Relay captured data to upstream clouds",
    "settings.upstreamWu": "Upstream Weather Underground URL",
    "settings.upstreamEcowitt": "Upstream Ecowitt URL",
    "settings.stationsTitle": "Stations & access",
    "settings.stationsSubtitle":
      "Manage visibility, names, and shared access for your stations.",
    "settings.stationsEmpty": "You don't own any stations yet.",
    "settings.stationPublic": "Public",
    "settings.stationPrivate": "Private",
    "settings.stationOwner": "Owner: {email}",
    "settings.stationNamePlaceholder": "Station name",
    "settings.saveName": "Save name",
    "settings.publicToggle": "Publicly visible",
    "settings.sharedAccess": "Shared access & history (emails)",
    "settings.sharedAccessPublicHint":
      "Public station — everyone sees live data & forecast; only the owner and shared emails see history.",
    "settings.sharedAccessPrivateHint":
      "Private station — only the owner and shared emails see live data and history.",
    "settings.domAlwaysPrivate":
      "Home station stays private; share access using emails below.",
    "settings.sharedAccessEmpty": "Not shared with anyone yet.",
    "settings.shareEmailPlaceholder": "user@gmail.com",
    "settings.shareAdd": "Share",
    "settings.revokeEmailAria": "Revoke access for {email}",
    "settings.deleteStation": "Delete",
    "settings.deleteConfirm": "Confirm delete",
    "settings.deleteCancel": "Cancel",
    "settings.deleteNote":
      "Historical measurements remain safely in the database.",

    // Wind rose
    "wind.fromTooltip":
      "Wind from {cardinal} ({deg}°) — arrow shows wind flow direction",
  },
  sk: {
    // Header & Auth Menu
    "header.currentTime": "Aktuálny čas",
    "header.poweredBy": "Prevádzkuje",
    "header.addNewStation": "Pridať novú stanicu",
    "header.settings": "Nastavenia",
    "header.logout": "Odhlásiť sa",
    "header.language": "Jazyk",
    "header.reload": "Obnoviť",

    // Add Station Modal
    "modal.title": "Pridať novú stanicu",
    "modal.step1": "Krok 1:",
    "modal.step2": "Krok 2:",
    "modal.latitude": "Zemepisná šírka (Lat)",
    "modal.longitude": "Zemepisná dĺžka (Lon)",
    "modal.place": "Miesto",
    "modal.type": "Typ stanice",
    "modal.typeGoGen": "GoGen Me 3900",
    "modal.typeWU": "Weather Underground",
    "modal.typeEcowitt": "Ecowitt (Vlastný server)",
    "modal.typeJson": "JSON API",
    "modal.passkeyLabel": "Upload Passkey (Povinné, min. 12 znakov)",
    "modal.passkeyPlaceholder":
      "Zadajte bezpečný, jedinečný passkey (min. 12 znakov)",
    "modal.passkeyRequired":
      "Passkey musí mať aspoň 12 znakov a nesmie byť 'dummy'.",
    "modal.cancel": "Zrušiť",
    "modal.submit": "Odoslať",
    "modal.submitting": "Odosiela sa…",
    "modal.done": "Hotovo",
    "modal.created": "Nová stanica bola vytvorená s station_id={id}",
    "modal.gogenIntro":
      "Podľa týchto krokov nastavte odosielanie dát zo stanice na www.met-hub.com:",
    "modal.gogenStep1": "Otvorte aplikáciu WS View v telefóne/tablete",
    "modal.gogenStep2": "Vyberte svoje zariadenie",
    "modal.gogenStep3":
      "Prejdite do nastavenia vlastného nahrávania (customized data upload)",
    "modal.gogenStep4": "Customized: Enable (Povoliť)",
    "modal.gogenStep5": "Protocol type same as: Ecowitt",
    "modal.gogenStep6": "Server IP / Hostname: www.met-hub.com",
    "modal.gogenStep7": "Path: /setData/{id}",
    "modal.gogenStep8": "Port: 80",
    "modal.gogenStep9": "Interval odosielania: 16 sekúnd",
    "modal.gogenStep10": "Uložiť a dokončiť",
    "modal.ecowittIntro":
      "Nastavte vlastné Ecowitt odosielanie na www.met-hub.com:",
    "modal.wuIntro":
      "Nastavte vlastné Weather Underground odosielanie na www.met-hub.com:",
    "modal.jsonIntro": "Posielajte HTTP POST požiadavky na ingest endpoint:",
    "modal.jsonPayload":
      "Formát payloadu: JSON s nameranými hodnotami (temp, humidity, windspeed, rainrate, pressurerel, atď.)",
    "modal.yourPasskey": "(vas-passkey)",
    "modal.publicLabel": "Verejná stanica (viditeľná pre každého)",

    // About & Login
    "about.description1":
      "Bezplatná stránka pre neprofesionálne meteostanice založená na open-source projekte",
    "about.currentlySee": "Aktuálne tu nájdete dáta zo staníc:",
    "about.signInHint":
      "Prihláste sa v pravom hornom rohu pre správu vlastných staníc a zobrazenie historických grafov.",
    "about.signInFailed": "Prihlásenie zlyhalo: {msg}",
    "about.signInFailedRetry": "Prihlásenie zlyhalo. Skúste to prosím znova.",
    "about.loginError": "Prihlásenie zlyhalo ({status})",

    // Weather Station
    "station.currentData": "AKTUÁLNE DÁTA",
    "station.dataDate": "Dátum dát",
    "station.dataTime": "Čas dát",
    "station.conditions": "PODMIENKY",
    "station.outdoor": "Vonku",
    "station.indoor": "Dnu",
    "station.outdoorTemp": "Vonkajšia teplota",
    "station.indoorTemp": "Vnútorná teplota",
    "station.past1h": "Posledná 1h",
    "station.feelsLike": "Pocitová:",
    "station.dewPoint": "Rosný bod:",
    "station.indoorHumidity": "Vnútorná vlhkosť:",
    "station.grassWatering": "Polievanie trávnika (ET₀)",
    "station.todaysNeed": "Dnešná potreba:",
    "station.et0Summary": "ET₀ {et0} mm − Zrážky {rain} mm (24h)",
    "station.et0Computing": "Počítam evapotranspiráciu trávnika…",
    "station.statusLoading": "Načítava sa",
    "station.statusHoldToday": "Dnes nepolievať",
    "station.statusWaterNow": "Poliať teraz",
    "station.statusLightWatering": "Mierne poliať",
    "station.statusSkipRain": "Netreba — dosť pršalo",
    "station.rainMm": "ZRÁŽKY (mm)",
    "station.fixed": "Fixné",
    "station.floating": "Plávajúce",
    "station.interval1h": "1 hodina",
    "station.interval3h": "3 hodiny",
    "station.interval6h": "6 hodín",
    "station.interval12h": "12 hodín",
    "station.interval1d": "1 deň",
    "station.interval3d": "3 dni",
    "station.interval1w": "1 týždeň",
    "station.interval4w": "4 týždne",
    "station.interval1y": "1 rok",

    // Forecast
    "forecast.title": "PREDPOVEĎ POČASIA",
    "forecast.source": "NÓRSKE METEO",
    "forecast.refresh": "Obnoviť",
    "forecast.sunrise": "Východ slnka",
    "forecast.sunset": "Západ slnka",
    "forecast.step24h": "24 hodín",
    "forecast.step6h": "6 hodín",
    "forecast.step1h": "1 hodina",
    "forecast.tempCurve": "Teplotná krivka",
    "forecast.rainMm": "Zrážky (mm)",
    "forecast.cloudsPct": "Oblačnosť (%)",
    "forecast.windSpeedKmh": "Rýchlosť vetra (km/h)",
    "forecast.creditLabel": "Zdroj dát a ikon:",
    "forecast.creditName": "Nórsky meteorologický inštitút (yr.no)",

    // Charts
    "charts.historicalData": "HISTORICKÉ DÁTA",
    "charts.location": "Poloha",
    "charts.prev": "Predch.",
    "charts.next": "Ďalšie",
    "charts.selectSensor": "Vyberte senzor",
    "charts.min": "Min",
    "charts.avg": "Priemer",
    "charts.max": "Max",
    "charts.first": "Prvá",
    "charts.last": "Posledná",
    "charts.page": "Strana",
    "charts.rangeSuffix": "(rozsah)",
    "charts.heatingState": "Stav kúrenia",
    "charts.targetSetpoint": "Cieľová teplota",
    "charts.indoorPrefix": "Vnútorná",
    "charts.rainfallAmount": "Množstvo zrážok",
    "charts.windDirection": "Smer vetra",
    "charts.grassEt0": "ET₀ trávnika (Evapotranspirácia)",
    "charts.rainfall": "Zrážky",
    "charts.et0Bar": "ET0",
    "charts.rainBar": "Zrážky",
    "charts.range3h": "3 hodiny",
    "charts.range6h": "6 hodín",
    "charts.range12h": "12 hodín",

    // Dom / Heating
    "dom.heatingEnergy": "KÚRENIE A ENERGIA",
    "dom.ratings": "Príkony",
    "dom.ratingsTooltip": "Nastaviť inštalovaný príkon izieb (kW)",
    "dom.activeLoad": "Aktívna záťaž",
    "dom.staleData": "Zastarané dáta",
    "dom.circuitsActive": "Aktívne okruhy: {active} z 10 (max {cap} kW)",
    "dom.consumption": "Spotreba",
    "dom.runtime": "Čas kúrenia: {time}",
    "dom.heatingRuntime": "Čas kúrenia",
    "dom.electricityRate": "Tarifa elektriny",
    "dom.openTariffChart": "Otvoriť graf histórie tarify",
    "dom.ntLow": "NT (Nízka)",
    "dom.vtHigh": "VT (Vysoká)",
    "dom.cheaperRate": "Lacnejší nočný prúd",
    "dom.standardRate": "Štandardná denná tarifa",
    "dom.waitingForData": "Čakám na dáta",
    "dom.heatedArea": "Vykurovaná plocha",
    "dom.totalArea": "(celkom {area} m²)",
    "dom.capacitySummary": "{kw} kW • {density} W/m² ({watts} W)",
    "dom.capacityTooltip":
      "Inštalovaný výkon: {kw} kW ({watts} W) • {density} W/m²\n• Vykurovacie fólie (8 izieb): {foilArea} m² ({foilKw} kW • ~{foilDensity} W/m²)\n• Vykurovacie rohože (2 kúpeľne): {matArea} m² ({matKw} kW • ~{matDensity} W/m²)",
    "dom.history": "História:",
    "dom.today": "Dnes",
    "dom.yesterday": "Včera",
    "dom.heatedRooms": "VYKUROVANÉ IZBY",
    "dom.down": "DOLE",
    "dom.up": "HORE",
    "dom.all10": "Všetky (10)",
    "dom.showAll10": "Zobraziť všetkých 10 izieb",
    "dom.toggleDownUp": "Prepnúť medzi prízemím a poschodím",
    "dom.downstairs": "Dole",
    "dom.upstairs": "Hore",
    "dom.downstairsRooms": "Dole (4 izby)",
    "dom.upstairsRooms": "Hore (6 izieb)",
    "dom.colAir": "Vzduch (°C)",
    "dom.colFloor": "Podlaha (°C)",
    "dom.colTarget": "Požad. (°C)",
    "dom.colActive": "Príkon (kW)",
    "dom.air": "Vzduch",
    "dom.floor": "Podlaha",
    "dom.req": "Požad.",
    "dom.power": "Výkon",
    "dom.summer": "Leto",
    "dom.summerTooltip": "Letný režim (kúrenie vypnuté)",
    "dom.eco": "Eko",
    "dom.ecoTooltip": "Aktívny útlm / nízky režim",
    "dom.hslTooltip": "Príznaky HSL: {code} (H = Kúri, S = Leto, L = Útlm/Eko)",
    "dom.hslHeatOn": "H = 1: Kúrenie aktívne",
    "dom.hslHeatOff": "H = 0: Kúrenie vypnuté",
    "dom.hslSummerOn": "S = 1: Letný režim aktívny (kúrenie vypnuté)",
    "dom.hslSummerOff": "S = 0: Vykurovacia sezóna",
    "dom.hslLowOn": "L = 1: Útlm / Eko aktívny",
    "dom.hslLowOff": "L = 0: Normálna cieľová teplota",
    "dom.hslUnknown": "{flag} = –: Bez dát",
    "dom.mat": "Rohož",
    "dom.foil": "Fólia",
    "dom.heatingMat": "Vykurovacia rohož",
    "dom.heatingFoil": "Vykurovacia fólia",
    "dom.roomTooltipMatFoil":
      "Izba: {area} m² • {type}: {heatedArea} m² ({density} W/m² pri {watts} W)",
    "dom.roomTooltipSimple": "Izba: {area} m² ({density} W/m²)",
    "dom.heatingTechMatTooltip":
      "Vykurovacia rohož (kúpeľňa): {heatedArea} m² • {density} W/m²",
    "dom.heatingTechFoilTooltip":
      "Vykurovacia fólia: {heatedArea} m² • {density} W/m²",
    "dom.heatingActiveTooltip": "Kúrenie aktívne: odber {kw} kW ({watts} W)",
    "dom.heatingIdleTooltip": "Neaktívne ({kw} kW / {watts} W menovitý výkon)",
    "dom.kwhTooltip":
      "Spotreba za obdobie: {kwh} kWh ({runtime} prevádzky pri {watts} W)",
    "dom.modalTitle": "Nastavenie výkonu elektrického kúrenia",
    "dom.modalDesc":
      "Nastavte inštalovaný príkon vykurovania (kW) pre jednotlivé izby. Plošná hustota a výpočty spotreby sa automaticky prepočítajú.",
    "dom.totalCapacity":
      "Celkový výkon ({area} m² vykurovaných • {density} W/m²):",
    "dom.foilsLine": "Fólie (8 izieb): {area} m² ({kw} kW • ~{density} W/m²)",
    "dom.matsLine": "Rohože (2 kúpeľne): {area} m² ({kw} kW • ~{density} W/m²)",
    "dom.resetDefaults": "Obnoviť pôvodné",
    "dom.cancel": "Zrušiť",
    "dom.save": "Uložiť",
    "dom.room.living_room": "OBÝVAČKA",
    "dom.room.guest_room": "HOSŤOVSKÁ",
    "dom.room.entry_hall": "VSTUPNÁ CHODBA",
    "dom.room.bath_down": "KÚPEĽŇA DOLE",
    "dom.room.bed_room": "SPÁLŇA",
    "dom.room.boys_room": "CHALANI",
    "dom.room.petra_room": "PETRA",
    "dom.room.bath_up": "KÚPEĽŇA HORE",
    "dom.room.wardrobe": "ŠATNÍK",
    "dom.room.hall_up": "CHODBA HORE",

    // Settings
    "settings.title": "Nastavenia",
    "settings.signInNotice": "Prihláste sa pre správu nastavení staníc.",
    "settings.back": "← Späť",
    "settings.loading": "Načítava sa…",
    "settings.adminOnly": "len admin",
    "settings.adminOnlyNotice":
      "Táto sekcia je dostupná iba pre administrátorov.",
    "settings.saving": "Ukladá sa…",
    "settings.retentionTitle": "Retencia dát",
    "settings.saveRetention": "Uložiť retenciu",
    "settings.retentionEnabled": "Retencia dát povolená (maže staré záznamy)",
    "settings.retentionOff": "Vypnuté — nič sa nikdy nemaže.",
    "settings.retentionDays": "Uchovať históriu (dni, min. 400)",
    "settings.retentionHour": "Spúšťať o hodine (UTC, 0-23)",
    "settings.lastRun": "Posledný beh: {val}",
    "settings.never": "nikdy",
    "settings.running": "Beží…",
    "settings.runNow": "Spustiť teraz",
    "settings.bridgeTitle": "Cloud bridge (odchytávanie a preposielanie)",
    "settings.saveBridge": "Uložiť bridge",
    "settings.autoClaim":
      "Automaticky registrovať neznáme stanice z odchyteného prenosu",
    "settings.autoClaimCap": "Limit automatických registrácií za deň (na IP)",
    "settings.forwardUpstream":
      "Preposielať zachytené dáta do cloudových služieb",
    "settings.upstreamWu": "Upstream Weather Underground URL",
    "settings.upstreamEcowitt": "Upstream Ecowitt URL",
    "settings.stationsTitle": "Stanice a prístupy",
    "settings.stationsSubtitle":
      "Spravujte viditeľnosť, názvy a zdieľaný prístup pre svoje stanice.",
    "settings.stationsEmpty": "Zatiaľ nevlastníte žiadne stanice.",
    "settings.stationPublic": "Verejná",
    "settings.stationPrivate": "Súkromná",
    "settings.stationOwner": "Vlastník: {email}",
    "settings.stationNamePlaceholder": "Názov stanice",
    "settings.saveName": "Uložiť názov",
    "settings.publicToggle": "Verejne viditeľná",
    "settings.sharedAccess": "Zdieľaný prístup a história (e-maily)",
    "settings.sharedAccessPublicHint":
      "Verejná stanica — každý vidí aktuálne dáta a predpoveď; históriu vidí len vlastník a zdieľané e-maily.",
    "settings.sharedAccessPrivateHint":
      "Súkromná stanica — aktuálne dáta aj históriu vidí len vlastník a zdieľané e-maily.",
    "settings.domAlwaysPrivate":
      "Domáca stanica zostáva súkromná; prístup zdieľajte e-mailom nižšie.",
    "settings.sharedAccessEmpty": "Zatiaľ nezdieľané s nikým.",
    "settings.shareEmailPlaceholder": "pouzivatel@gmail.com",
    "settings.shareAdd": "Zdieľať",
    "settings.revokeEmailAria": "Odobrať prístup pre {email}",
    "settings.deleteStation": "Zmazať",
    "settings.deleteConfirm": "Potvrdiť zmazanie",
    "settings.deleteCancel": "Zrušiť",
    "settings.deleteNote": "Historické merania ostanú bezpečne v databáze.",

    // Wind rose
    "wind.fromTooltip":
      "Vietor zo smeru {cardinal} ({deg}°) — šípka ukazuje smer prúdenia vetra",
  },
} as const;

export type TranslationKey = keyof typeof translations.en;

export const sensorTranslations: Record<Lang, Record<string, string>> = {
  en: {
    // Weather station sensors
    et0: "Grass ET0",
    feelslike: "Feels like",
    dewpt: "Dew Point",
    temp: "Temp",
    humidity: "Humidity",
    tempin: "Temperature IN",
    humidityin: "Humidity IN",
    pressureabs: "Pressure",
    pressurerel: "Pressure",
    solarradiation: "Solar",
    uv: "UV",
    rainrate: "Rain",
    eventrain: "Event rain",
    hourlyrain: "Hourly",
    dailyrain: "Daily",
    weeklyrain: "Weekly",
    monthlyrain: "Monthly",
    totalrain: "Total",
    winddir: "Wind dir",
    windspeed: "Speed",
    windgust: "Gust",
    maxdailygust: "Daily",

    // Dom sensors
    tarif: "Tarif",
    room_air: "Air",
    room_floor: "Floor",
    living_room_air: "Living room - air",
    living_room_floor: "Living room - floor",
    living_room_reqall: "Living room - req",
    living_room_heat: "Living room - heating",
    guest_room_air: "Guest room - air",
    guest_room_floor: "Guest room - floor",
    guest_room_reqall: "Guest room - req",
    guest_room_heat: "Guest room - heating",
    bed_room_air: "Bedroom - air",
    bed_room_floor: "Bedroom - floor",
    bed_room_reqall: "Bedroom - req",
    bed_room_heat: "Bedroom - heating",
    boys_room_air: "Boys - air",
    boys_room_floor: "Boys - floor",
    boys_room_reqall: "Boys - req",
    boys_room_heat: "Boys - heating",
    petra_room_air: "Petra - air",
    petra_room_floor: "Petra - floor",
    petra_room_reqall: "Petra - req",
    petra_room_heat: "Petra - heating",
    entry_hall_air: "Entry hall - air",
    entry_hall_floor: "Entry hall - floor",
    entry_hall_reqall: "Entry hall - req",
    entry_hall_heat: "Entry hall - heating",
    bath_down_air: "Bathroom down - air",
    bath_down_floor: "Bathroom down - floor",
    bath_down_reqall: "Bathroom down - req",
    bath_down_heat: "Bathroom down - heating",
    bath_up_air: "Bathroom up - air",
    bath_up_floor: "Bathroom up - floor",
    bath_up_reqall: "Bathroom up - req",
    bath_up_heat: "Bathroom up - heating",
    wardrobe_air: "Wardrobe - air",
    wardrobe_floor: "Wardrobe - floor",
    wardrobe_reqall: "Wardrobe - req",
    wardrobe_heat: "Wardrobe - heating",
    hall_up_air: "Hall up - air",
    hall_up_floor: "Hall up - floor",
    hall_up_reqall: "Hall up - req",
    hall_up_heat: "Hall up - heating",
  },
  sk: {
    // Weather station sensors
    et0: "ET₀ trávnika",
    feelslike: "Pocitová",
    dewpt: "Rosný bod",
    temp: "Teplota",
    humidity: "Vlhkosť",
    tempin: "Teplota DNU",
    humidityin: "Vlhkosť DNU",
    pressureabs: "Tlak",
    pressurerel: "Tlak rel.",
    solarradiation: "Slnko",
    uv: "UV",
    rainrate: "Dážď",
    eventrain: "Zrážky udalosť",
    hourlyrain: "Hodinové",
    dailyrain: "Denné",
    weeklyrain: "Týždenné",
    monthlyrain: "Mesačné",
    totalrain: "Celkové",
    winddir: "Smer vetra",
    windspeed: "Rýchlosť",
    windgust: "Nárazy",
    maxdailygust: "Denné max",

    // Dom sensors
    tarif: "Tarifa",
    room_air: "Vzduch",
    room_floor: "Podlaha",
    living_room_air: "Obývačka - vzduch",
    living_room_floor: "Obývačka - podlaha",
    living_room_reqall: "Obývačka - požadovaná",
    living_room_heat: "Obývačka - kúrenie",
    guest_room_air: "Hosťovská - vzduch",
    guest_room_floor: "Hosťovská - podlaha",
    guest_room_reqall: "Hosťovská - požadovaná",
    guest_room_heat: "Hosťovská - kúrenie",
    bed_room_air: "Spálňa - vzduch",
    bed_room_floor: "Spálňa - podlaha",
    bed_room_reqall: "Spálňa - požadovaná",
    bed_room_heat: "Spálňa - kúrenie",
    boys_room_air: "Chalani - vzduch",
    boys_room_floor: "Chalani - podlaha",
    boys_room_reqall: "Chalani - požadovaná",
    boys_room_heat: "Chalani - kúrenie",
    petra_room_air: "Petra - vzduch",
    petra_room_floor: "Petra - podlaha",
    petra_room_reqall: "Petra - požadovaná",
    petra_room_heat: "Petra - kúrenie",
    entry_hall_air: "Vstupná chodba - vzduch",
    entry_hall_floor: "Vstupná chodba - podlaha",
    entry_hall_reqall: "Vstupná chodba - požadovaná",
    entry_hall_heat: "Vstupná chodba - kúrenie",
    bath_down_air: "Kúpeľňa dole - vzduch",
    bath_down_floor: "Kúpeľňa dole - podlaha",
    bath_down_reqall: "Kúpeľňa dole - požadovaná",
    bath_down_heat: "Kúpeľňa dole - kúrenie",
    bath_up_air: "Kúpeľňa hore - vzduch",
    bath_up_floor: "Kúpeľňa hore - podlaha",
    bath_up_reqall: "Kúpeľňa hore - požadovaná",
    bath_up_heat: "Kúpeľňa hore - kúrenie",
    wardrobe_air: "Šatník - vzduch",
    wardrobe_floor: "Šatník - podlaha",
    wardrobe_reqall: "Šatník - požadovaná",
    wardrobe_heat: "Šatník - kúrenie",
    hall_up_air: "Chodba hore - vzduch",
    hall_up_floor: "Chodba hore - podlaha",
    hall_up_reqall: "Chodba hore - požadovaná",
    hall_up_heat: "Chodba hore - kúrenie",
  },
};

export const cardinalLabels: Record<Lang, string[]> = {
  en: [
    "N",
    "NNE",
    "NE",
    "ENE",
    "E",
    "ESE",
    "SE",
    "SSE",
    "S",
    "SSW",
    "SW",
    "WSW",
    "W",
    "WNW",
    "NW",
    "NNW",
  ],
  sk: [
    "S",
    "SSV",
    "SV",
    "VSV",
    "V",
    "VJV",
    "JV",
    "JJV",
    "J",
    "JJZ",
    "JZ",
    "ZJZ",
    "Z",
    "ZSZ",
    "SZ",
    "SSZ",
  ],
};

export const compassAxisLabels: Record<
  Lang,
  { N: string; E: string; S: string; W: string }
> = {
  en: { N: "N", E: "E", S: "S", W: "W" },
  sk: { N: "S", E: "V", S: "J", W: "Z" },
};

function detectInitialLang(): Lang {
  if (typeof window !== "undefined") {
    try {
      const saved = window.localStorage?.getItem(LANG_STORAGE_KEY);
      if (saved === "sk" || saved === "en") return saved;
    } catch {
      // ignore storage restrictions
    }
    const navLang = (
      typeof navigator !== "undefined" ? navigator.language : ""
    ).toLowerCase();
    if (navLang.startsWith("sk") || navLang.startsWith("cs")) {
      return "sk";
    }
  }
  return "en";
}

class I18nStore {
  lang: Lang = detectInitialLang();

  constructor() {
    makeObservable(this, {
      lang: observable,
      setLang: action,
      toggleLang: action,
    });
    if (typeof document !== "undefined") {
      document.documentElement.lang = this.lang;
    }
  }

  setLang(lang: Lang) {
    this.lang = lang;
    if (typeof window !== "undefined") {
      try {
        window.localStorage?.setItem(LANG_STORAGE_KEY, lang);
      } catch {
        // ignore storage restrictions
      }
    }
    if (typeof document !== "undefined") {
      document.documentElement.lang = lang;
    }
  }

  toggleLang() {
    this.setLang(this.lang === "sk" ? "en" : "sk");
  }
}

export const i18n = new I18nStore();

export function t(
  key: TranslationKey,
  vars?: Record<string, string | number>,
): string {
  const dict = translations[i18n.lang] ?? translations.en;
  let msg: string = dict[key] ?? translations.en[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      msg = msg.replace(new RegExp(`\\{${k}\\}`, "g"), String(v));
    }
  }
  return msg;
}

export function tSensor(sensorId: string, fallback: string): string {
  const dict = sensorTranslations[i18n.lang] ?? sensorTranslations.en;
  return dict[sensorId] ?? fallback;
}
